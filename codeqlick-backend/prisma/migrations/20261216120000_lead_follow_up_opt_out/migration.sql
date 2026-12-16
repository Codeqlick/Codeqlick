-- When a lead turned the follow-up emails off from the link in them (architecture 4.3, decision 156).
-- Null means they receive them.

-- AlterTable
ALTER TABLE "leads" ADD COLUMN     "follow_ups_opted_out_at" TIMESTAMPTZ(3);
