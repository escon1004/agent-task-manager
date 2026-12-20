-- sub-tasks: a task may hang under a parent task
ALTER TABLE "Task" ADD COLUMN "parentId" TEXT;
CREATE INDEX "Task_parentId_idx" ON "Task"("parentId");
