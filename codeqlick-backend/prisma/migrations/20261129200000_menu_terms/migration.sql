-- The owner accepts the terms of Menu when creating a menu (architecture 4.20, decision 149): the
-- version and the date. Null for menus made before, which ask on their owner's next editor save.

-- AlterTable
ALTER TABLE "menus" ADD COLUMN     "terms_accepted_at" TIMESTAMPTZ(3),
ADD COLUMN     "terms_version" VARCHAR(20);
