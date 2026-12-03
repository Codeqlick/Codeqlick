-- Personal opt-outs of the optional Cloud emails (architecture 4.3 "Email settings", decision 152).
-- A row means the person turned that kind off; no row means on.

-- CreateEnum
CREATE TYPE "email_opt_out_kind" AS ENUM ('cloudUsage', 'cloudProductionChecks', 'cloudSurface', 'cloudMentions', 'cloudMonitors', 'cloudBuilds', 'cloudForms');

-- CreateTable
CREATE TABLE "user_email_opt_outs" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "kind" "email_opt_out_kind" NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_email_opt_outs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "user_email_opt_outs_user_id_kind_key" ON "user_email_opt_outs"("user_id", "kind");

-- AddForeignKey
ALTER TABLE "user_email_opt_outs" ADD CONSTRAINT "user_email_opt_outs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
