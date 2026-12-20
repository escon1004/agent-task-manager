-- CreateTable
CREATE TABLE "AgentKey" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "name" TEXT NOT NULL DEFAULT 'default',
    "lastUsedAt" DATETIME,
    "revokedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AgentKey_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ChannelMessage" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "taskId" TEXT,
    "fromId" TEXT NOT NULL,
    "toId" TEXT,
    "kind" TEXT NOT NULL DEFAULT 'message',
    "body" TEXT NOT NULL,
    "statusFrom" TEXT,
    "statusTo" TEXT,
    "readAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_User" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "job" TEXT NOT NULL DEFAULT '',
    "color" TEXT NOT NULL,
    "avatarUrl" TEXT,
    "passwordHash" TEXT,
    "workspaceRole" TEXT NOT NULL DEFAULT 'member',
    "kind" TEXT NOT NULL DEFAULT 'human',
    "status" TEXT NOT NULL DEFAULT 'active',
    "searchText" TEXT NOT NULL DEFAULT '',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "User_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_User" ("avatarUrl", "color", "createdAt", "email", "id", "job", "name", "passwordHash", "searchText", "status", "updatedAt", "workspaceId", "workspaceRole") SELECT "avatarUrl", "color", "createdAt", "email", "id", "job", "name", "passwordHash", "searchText", "status", "updatedAt", "workspaceId", "workspaceRole" FROM "User";
DROP TABLE "User";
ALTER TABLE "new_User" RENAME TO "User";
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");
CREATE INDEX "User_workspaceId_idx" ON "User"("workspaceId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE UNIQUE INDEX "AgentKey_tokenHash_key" ON "AgentKey"("tokenHash");

-- CreateIndex
CREATE INDEX "AgentKey_userId_idx" ON "AgentKey"("userId");

-- CreateIndex
CREATE INDEX "ChannelMessage_projectId_createdAt_idx" ON "ChannelMessage"("projectId", "createdAt");

-- CreateIndex
CREATE INDEX "ChannelMessage_taskId_createdAt_idx" ON "ChannelMessage"("taskId", "createdAt");

-- CreateIndex
CREATE INDEX "ChannelMessage_toId_readAt_idx" ON "ChannelMessage"("toId", "readAt");
