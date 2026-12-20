-- AlterTable
ALTER TABLE "User" ADD COLUMN     "bluestarId" TEXT;

-- CreateTable
CREATE TABLE "PersistCursor" (
    "stream" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PersistCursor_pkey" PRIMARY KEY ("stream")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_bluestarId_key" ON "User"("bluestarId");

