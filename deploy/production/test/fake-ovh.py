"""A stand-in for OVH's API in the CI (deploy/production/test/test.sh): DNS zones in memory.

    fake-ovh.py <port> <state.json> <calls.log>

It checks every request's signature like OVH does (keys ci-application, ci-secret and ci-consumer, its clock an hour ahead of the
machine's, so a caller that ignores /auth/time is refused), reads the zones from state.json at each
request and writes them back, and logs each call's method, path and body. A zone's "broken": true
answers 500 to every write, "broken": "refresh" only to that one, and "broken": "POST" only to
that method. Asked for an empty subDomain it lists every name of the zone, as OVH does.
"""
import hashlib
import json
import sys
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs, urlsplit

PORT, STATE, CALLS = int(sys.argv[1]), sys.argv[2], sys.argv[3]
BASE = f"http://127.0.0.1:{PORT}/1.0"
AHEAD = 3600


class Api(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def answer(self, status, value):
        data = json.dumps(value).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def handle_call(self):
        now = int(time.time()) + AHEAD
        path = self.path.removeprefix("/1.0")
        if path == "/auth/time":
            return self.answer(200, now)
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0)).decode()
        stamp = self.headers.get("X-Ovh-Timestamp", "0")
        signed = "+".join(["ci-secret", "ci-consumer", self.command, BASE + path, body, stamp])
        good = "$1$" + hashlib.sha1(signed.encode()).hexdigest()
        if self.headers.get("X-Ovh-Application") != "ci-application":
            return self.answer(403, {"message": "Invalid application key"})
        if self.headers.get("X-Ovh-Signature") != good or abs(int(stamp) - now) > 60:
            return self.answer(400, {"message": "Invalid signature"})
        with open(CALLS, "a", encoding="utf-8") as log:
            log.write(f"{self.command} {path} {body}\n")
        with open(STATE, encoding="utf-8") as file:
            zones = json.load(file)
        url = urlsplit(path)
        parts = url.path.strip("/").split("/")
        zone = zones.get(parts[2]) if parts[:2] == ["domain", "zone"] and len(parts) > 2 else None
        if zone is None:
            return self.answer(404, {"message": "This service does not exist"})
        broken = zone.get("broken")
        if self.command != "GET" and (broken is True or broken in (parts[-1], self.command)):
            return self.answer(500, {"message": "Internal error"})
        records = zone["records"]
        rest = parts[3:]
        result = None
        if not rest and self.command == "GET":
            result = {"name": parts[2]}
        elif rest == ["refresh"] and self.command == "POST":
            zone["refreshed"] = zone.get("refreshed", 0) + 1
        elif rest == ["record"] and self.command == "GET":
            query = parse_qs(url.query, keep_blank_values=True)
            result = [
                r["id"]
                for r in records
                if r["fieldType"] == query["fieldType"][0] and query["subDomain"][0] in ("", r["subDomain"])
            ]
        elif rest == ["record"] and self.command == "POST":
            new = json.loads(body)
            if not isinstance(new["ttl"], int):
                return self.answer(400, {"message": "ttl must be a number"})
            if any(r["subDomain"] == new["subDomain"] and r["fieldType"] == "CNAME" for r in records):
                return self.answer(409, {"message": "a CNAME is already there"})
            new["id"] = max([r["id"] for r in records], default=0) + 1
            records.append(new)
            result = new
        elif len(rest) == 2 and rest[0] == "record":
            record = next((r for r in records if str(r["id"]) == rest[1]), None)
            if record is None:
                return self.answer(404, {"message": "no such record"})
            if self.command == "GET":
                result = record
            elif self.command == "PUT":
                record.update(json.loads(body))
            elif self.command == "DELETE":
                records.remove(record)
        else:
            return self.answer(404, {"message": "Got an invalid (or empty) URL"})
        with open(STATE, "w", encoding="utf-8") as file:
            json.dump(zones, file)
        return self.answer(200, result)

    do_GET = do_POST = do_PUT = do_DELETE = handle_call


HTTPServer(("127.0.0.1", PORT), Api).serve_forever()
