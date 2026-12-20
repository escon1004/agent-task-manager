-- personal agents: the user an agent belongs to
ALTER TABLE "User" ADD COLUMN "ownerId" TEXT;
CREATE INDEX "User_ownerId_idx" ON "User"("ownerId");
