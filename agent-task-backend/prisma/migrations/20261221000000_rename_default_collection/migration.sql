-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_SearchConfig" (
    "workspaceId" TEXT NOT NULL PRIMARY KEY,
    "qdrantUrl" TEXT,
    "qdrantApiKeyEnc" TEXT,
    "qdrantApiKeyLast4" TEXT,
    "collection" TEXT NOT NULL DEFAULT 'agent_task_tasks',
    "defaultMode" TEXT NOT NULL DEFAULT 'hybrid',
    "sourceTask" BOOLEAN NOT NULL DEFAULT true,
    "sourceChecklist" BOOLEAN NOT NULL DEFAULT true,
    "sourceComment" BOOLEAN NOT NULL DEFAULT true,
    "tokenizer" TEXT NOT NULL DEFAULT 'ko_bigram',
    "candidates" INTEGER NOT NULL DEFAULT 50,
    "tasksVersion" INTEGER NOT NULL DEFAULT 0,
    "memoriesVersion" INTEGER NOT NULL DEFAULT 0,
    "denseDimension" INTEGER,
    "denseModel" TEXT,
    "lastIndexedAt" DATETIME,
    "lastError" TEXT,
    "updatedById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "SearchConfig_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_SearchConfig" ("candidates", "collection", "createdAt", "defaultMode", "denseDimension", "denseModel", "lastError", "lastIndexedAt", "memoriesVersion", "qdrantApiKeyEnc", "qdrantApiKeyLast4", "qdrantUrl", "sourceChecklist", "sourceComment", "sourceTask", "tasksVersion", "tokenizer", "updatedAt", "updatedById", "workspaceId") SELECT "candidates", "collection", "createdAt", "defaultMode", "denseDimension", "denseModel", "lastError", "lastIndexedAt", "memoriesVersion", "qdrantApiKeyEnc", "qdrantApiKeyLast4", "qdrantUrl", "sourceChecklist", "sourceComment", "sourceTask", "tasksVersion", "tokenizer", "updatedAt", "updatedById", "workspaceId" FROM "SearchConfig";
DROP TABLE "SearchConfig";
ALTER TABLE "new_SearchConfig" RENAME TO "SearchConfig";
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

