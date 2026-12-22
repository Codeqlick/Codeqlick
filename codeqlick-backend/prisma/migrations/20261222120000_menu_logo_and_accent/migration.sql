-- A menu's logo (a file name in its photo folder) and its accent colour (architecture 4.20, 3b).
-- Both null means the menu looks as before.

-- AlterTable
ALTER TABLE "menus" ADD COLUMN     "accent_color" VARCHAR(7),
ADD COLUMN     "logo" VARCHAR(41);
