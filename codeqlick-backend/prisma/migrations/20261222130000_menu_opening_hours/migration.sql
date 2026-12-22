-- A menu's weekly opening hours (architecture 4.20, 3c), a setting next to the logo and the colour.
-- Null shows none.

-- AlterTable
ALTER TABLE "menus" ADD COLUMN     "opening_hours" JSONB;
