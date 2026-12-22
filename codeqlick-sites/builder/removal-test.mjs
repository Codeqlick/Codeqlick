// A removal wins over the builds and drafts asked for before it (also one still running or waiting
// in the queue), and not over those asked for after it:
//   node removal-test.mjs <url> <token> <sites dir>
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";

const [base, token, sites] = process.argv.slice(2);
const auth = { Authorization: `Bearer ${token}` };
const { presets } = await (
  await fetch(`${base}/presets`, { headers: auth })
).json();
const [preset] = presets;
// Long enough for the request to arrive, far shorter than a build.
const ARRIVAL_MS = 300;
const wait = () => new Promise((resolve) => setTimeout(resolve, ARRIVAL_MS));

/** Starts a job (`/build` or `/drafts`); `done` says whether it has answered already. */
function post(path, slug, more) {
  const job = { done: false };
  job.answer = fetch(`${base}${path}`, {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({
      slug,
      preset: preset.key,
      content: { ...preset.content, url: `https://${slug}.demo.codeqlick.com` },
      ...more,
    }),
  }).then(async (response) => {
    job.done = true;
    return { status: response.status, body: await response.json() };
  });
  return job;
}
const build = (slug) =>
  post("/build", slug, { domains: [`${slug}.demo.codeqlick.com`] });

async function remove(path) {
  const response = await fetch(`${base}${path}`, {
    method: "DELETE",
    headers: auth,
  });
  assert.equal(response.status, 200);
  return response.json();
}

const has = (slug, file) => existsSync(join(sites, slug, file));
/** Nothing of the site is left to publish: never published, or marked for the host to take down. */
const assertDown = (slug) =>
  assert.ok(
    !has(slug, "current") || has(slug, "remove"),
    `${slug} was published again`,
  );
const assertUp = (slug) => {
  assert.ok(has(slug, "current/index.html"), `${slug} is published`);
  assert.equal(has(slug, "remove"), false, `${slug} is not marked for removal`);
};
async function assertCancelled(job) {
  const { status, body } = await job.answer;
  assert.equal(status, 422, JSON.stringify(body));
  assert.equal(body.ok, false);
  assert.match(body.error, /removed|discarded/);
}
async function assertBuilt(job) {
  const { status, body } = await job.answer;
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.ok, true);
}

// A first build: there is no folder to mark yet.
const first = build("ci-removed-new");
await wait();
await remove("/sites/ci-removed-new");
assert.equal(
  first.done,
  false,
  "the site was removed while its first build ran",
);
await assertCancelled(first);
assertDown("ci-removed-new");

// A rebuild of a published site.
await assertBuilt(build("ci-removed"));
assertUp("ci-removed");
const rebuild = build("ci-removed");
await wait();
assert.deepEqual(await remove("/sites/ci-removed"), {
  ok: true,
  removed: true,
});
assert.equal(
  rebuild.done,
  false,
  "the site was removed while it was being rebuilt",
);
await assertCancelled(rebuild);
assert.ok(has("ci-removed", "remove"), "still marked for removal");

// Asked for after the removal: published again, and no longer on its way out.
await assertBuilt(build("ci-removed"));
assertUp("ci-removed");

// Waiting in the queue behind another site's build, which is not affected.
const ahead = build("ci-kept");
await wait();
const waiting = build("ci-removed-queued");
await wait();
await remove("/sites/ci-removed-queued");
assert.equal(
  waiting.done,
  false,
  "the site was removed while its build waited",
);
await assertBuilt(ahead);
await assertCancelled(waiting);
assertUp("ci-kept");
assertDown("ci-removed-queued");

// A draft discarded while it is being built.
const draftOf = () =>
  post("/drafts", "ci-removed", {
    base: "/site-draft/ci-removed-draft-key-01",
  });
const served = async () =>
  (await fetch(`${base}/drafts/ci-removed/`, { headers: auth })).status === 200;
const draft = draftOf();
await wait();
await remove("/drafts/ci-removed");
assert.equal(
  draft.done,
  false,
  "the draft was discarded while it was being built",
);
await assertCancelled(draft);
assert.equal(await served(), false, "no preview of the discarded draft");
// Discarding a draft leaves the published site alone, and the next draft is served.
assertUp("ci-removed");
await assertBuilt(draftOf());
assert.equal(await served(), true);
await remove("/drafts/ci-removed");

console.log("removal ok");
