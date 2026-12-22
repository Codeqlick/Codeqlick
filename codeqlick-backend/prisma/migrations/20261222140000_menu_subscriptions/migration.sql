-- Menu's paid plan (architecture 4.20, 3e): one row per account with its Stripe customer and
-- subscription. Additive: the previous release ignores the table.
-- CreateTable
CREATE TABLE "menu_subscriptions" (
    "user_id" UUID NOT NULL,
    "stripe_customer_id" VARCHAR(100) NOT NULL,
    "stripe_subscription_id" VARCHAR(100),
    "status" VARCHAR(30),
    "current_period_end" TIMESTAMPTZ(3),
    "cancel_at_period_end" BOOLEAN NOT NULL DEFAULT false,
    "amount_cents" INTEGER,
    "since" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "menu_subscriptions_pkey" PRIMARY KEY ("user_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "menu_subscriptions_stripe_customer_id_key" ON "menu_subscriptions"("stripe_customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "menu_subscriptions_stripe_subscription_id_key" ON "menu_subscriptions"("stripe_subscription_id");

-- AddForeignKey
ALTER TABLE "menu_subscriptions" ADD CONSTRAINT "menu_subscriptions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

