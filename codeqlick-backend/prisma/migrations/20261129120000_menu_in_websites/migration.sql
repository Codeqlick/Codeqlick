-- A basic website shows a menu of the Menu app on /carta (architecture 4.20, part 2b): the link
-- (one menu, one website), when it was made and last built, when the next build for menu changes
-- is due, and the one-off move of the old menu in the site's content.

-- AlterTable
ALTER TABLE "managed_sites" ADD COLUMN     "menu_built_at" TIMESTAMPTZ(3),
ADD COLUMN     "menu_dirty_at" TIMESTAMPTZ(3),
ADD COLUMN     "menu_dirty_seq" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "menu_id" UUID,
ADD COLUMN     "menu_linked_at" TIMESTAMPTZ(3),
ADD COLUMN     "menu_migrated_at" TIMESTAMPTZ(3),
ADD COLUMN     "menu_migration_note" VARCHAR(2000);

-- CreateIndex
CREATE UNIQUE INDEX "managed_sites_menu_id_key" ON "managed_sites"("menu_id");

-- AddForeignKey
ALTER TABLE "managed_sites" ADD CONSTRAINT "managed_sites_menu_id_fkey" FOREIGN KEY ("menu_id") REFERENCES "menus"("id") ON DELETE SET NULL ON UPDATE CASCADE;
