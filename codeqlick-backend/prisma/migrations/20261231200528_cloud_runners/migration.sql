-- CreateEnum
CREATE TYPE "CloudRunnerMachine" AS ENUM ('OWNER', 'USERS');

-- CreateEnum
CREATE TYPE "CloudInstanceKind" AS ENUM ('TEST_APP');

-- CreateEnum
CREATE TYPE "CloudInstanceState" AS ENUM ('PREPARING', 'STARTING', 'RUNNING', 'CRASHED', 'FAILED', 'STOPPING');

-- CreateTable
CREATE TABLE "cloud_runners" (
    "id" UUID NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "machine" "CloudRunnerMachine" NOT NULL,
    "address" VARCHAR(45) NOT NULL,
    "token_hash" VARCHAR(64),
    "trusted_at" TIMESTAMPTZ(3),
    "last_seen_at" TIMESTAMPTZ(3),
    "version" VARCHAR(40),
    "memory_free_mb" INTEGER,
    "disk_free_mb" INTEGER,
    "error" VARCHAR(500),
    "stray_instances" INTEGER NOT NULL DEFAULT 0,
    "announced" VARCHAR(20),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cloud_runners_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cloud_instances" (
    "id" UUID NOT NULL,
    "runner_id" UUID NOT NULL,
    "kind" "CloudInstanceKind" NOT NULL,
    "state" "CloudInstanceState",
    "restarts" INTEGER,
    "started_at" TIMESTAMPTZ(3),
    "memory_bytes" BIGINT,
    "exit_code" INTEGER,
    "error" VARCHAR(500),
    "output" VARCHAR(4000),
    "reported_at" TIMESTAMPTZ(3),
    "not_running_since" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cloud_instances_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "cloud_runners_machine_key" ON "cloud_runners"("machine");

-- CreateIndex
CREATE UNIQUE INDEX "cloud_runners_address_key" ON "cloud_runners"("address");

-- CreateIndex
CREATE UNIQUE INDEX "cloud_runners_token_hash_key" ON "cloud_runners"("token_hash");

-- CreateIndex
CREATE INDEX "cloud_instances_runner_id_idx" ON "cloud_instances"("runner_id");

-- AddForeignKey
ALTER TABLE "cloud_instances" ADD CONSTRAINT "cloud_instances_runner_id_fkey" FOREIGN KEY ("runner_id") REFERENCES "cloud_runners"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
