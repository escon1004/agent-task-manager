-- AlterTable
ALTER TABLE "User" ADD COLUMN "bluestarId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "User_bluestarId_key" ON "User"("bluestarId");

