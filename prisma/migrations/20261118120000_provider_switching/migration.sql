-- CreateEnum
CREATE TYPE "AttemptPendingReason" AS ENUM ('ON_HOLD');

-- AlterTable
ALTER TABLE "payment_attempts" ADD COLUMN     "pendingReason" "AttemptPendingReason";

-- CreateTable
CREATE TABLE "provider_settings" (
    "provider" TEXT NOT NULL,
    "isEnabled" BOOLEAN NOT NULL DEFAULT true,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "provider_settings_pkey" PRIMARY KEY ("provider")
);

-- CreateIndex
CREATE UNIQUE INDEX "payment_attempts_provider_providerSessionId_key" ON "payment_attempts"("provider", "providerSessionId");

