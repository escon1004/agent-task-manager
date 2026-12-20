# Prisma → Redis 저장소 사용 패턴 조사

## 범위와 집계 기준

- 대상: `agent-task-backend/src/**/*.ts`의 실제 Prisma 호출. 경로와 줄 번호는 `src/` 기준이다.
- `this.prisma.<model>.<op>`와 `modules/auth.controller.ts`의 interactive transaction `tx.<model>.<op>`를 포함한다. `store/load.ts`의 동적 `delegate.findMany()`도 별도 행으로 포함한다.
- 횟수는 정적 호출 지점 수이며, `for`/`map` 안에서 실행되는-runtime이 아니라 실제 실행 횟수가 아니다. `findUniqueOrThrow`처럼 실제 메서드 이름이 다른 것은 따로 집계한다.
- 주석, 타입 import, `store/redis-store.ts`의 Redis `tx`/delegate 구현은 Prisma 호출 집계에서 제외한다.

## 1) 연산 표

총 126행(동적 delegate 1행 포함), 호출 지점 264개.

| model | 연산 | 횟수 | 예시 파일:줄 |
|---|---|---:|---|
| absence | create | 2 | modules/users.controller.ts:96, modules/users.controller.ts:120 |
| absence | deleteMany | 2 | modules/users.controller.ts:103, modules/users.controller.ts:129 |
| absence | findMany | 5 | modules/members.controller.ts:102, modules/members.controller.ts:133 |
| accessRequest | create | 1 | modules/auth.controller.ts:201 |
| activity | count | 1 | modules/tasks.controller.ts:537 |
| activity | create | 1 | services/activity.service.ts:24 |
| activity | delete | 1 | modules/tasks.controller.ts:597 |
| activity | findMany | 5 | modules/misc.controller.ts:75, modules/tasks.controller.ts:543 |
| activity | findUnique | 1 | modules/tasks.controller.ts:571 |
| activity | update | 1 | modules/tasks.controller.ts:584 |
| agentAction | create | 1 | modules/agent.controller.ts:351 |
| agentAction | findFirst | 1 | modules/agent.controller.ts:519 |
| agentAction | update | 3 | modules/agent.controller.ts:524, modules/agent.controller.ts:534 |
| agentConversation | create | 2 | modules/agent.controller.ts:151, modules/agent.controller.ts:167 |
| agentConversation | deleteMany | 1 | services/memory.service.ts:225 |
| agentConversation | findFirst | 3 | modules/agent.controller.ts:143, modules/agent.controller.ts:150 |
| agentConversation | findMany | 2 | modules/agent.controller.ts:159, services/memory.service.ts:82 |
| agentConversation | findUniqueOrThrow | 1 | modules/agent.controller.ts:287 |
| agentConversation | update | 3 | modules/agent.controller.ts:245, modules/agent.controller.ts:363 |
| agentKey | create | 1 | modules/a2a.controller.ts:86 |
| agentKey | findUnique | 1 | common/auth.ts:71 |
| agentKey | update | 1 | common/auth.ts:74 |
| agentMemory | count | 4 | services/memory.service.ts:117, services/memory.service.ts:118 |
| agentMemory | create | 1 | services/memory.service.ts:194 |
| agentMemory | delete | 1 | services/memory.service.ts:158 |
| agentMemory | deleteMany | 1 | services/memory.service.ts:223 |
| agentMemory | findFirst | 1 | search/search.service.ts:709 |
| agentMemory | findMany | 6 | search/search.service.ts:183, search/search.service.ts:682 |
| agentMemory | findUnique | 2 | services/memory.service.ts:109, services/memory.service.ts:150 |
| agentMemory | update | 1 | services/memory.service.ts:193 |
| agentMemory | updateMany | 1 | services/memory.service.ts:175 |
| agentMessage | count | 2 | modules/agent.controller.ts:243, modules/agent.controller.ts:321 |
| agentMessage | create | 2 | modules/agent.controller.ts:244, modules/agent.controller.ts:336 |
| agentMessage | findFirst | 1 | modules/agent.controller.ts:221 |
| agentMessage | findMany | 2 | modules/agent.controller.ts:222, modules/agent.controller.ts:314 |
| agentMessage | findUnique | 1 | modules/agent.controller.ts:320 |
| agentMessage | findUniqueOrThrow | 3 | modules/agent.controller.ts:364, modules/agent.controller.ts:532 |
| channelMessage | create | 1 | modules/a2a.controller.ts:202 |
| channelMessage | findFirst | 1 | modules/a2a.controller.ts:169 |
| channelMessage | findMany | 2 | modules/a2a.controller.ts:111, modules/a2a.controller.ts:120 |
| channelMessage | updateMany | 1 | modules/a2a.controller.ts:112 |
| checklistItem | aggregate | 1 | modules/tasks.controller.ts:419 |
| checklistItem | create | 1 | modules/tasks.controller.ts:420 |
| checklistItem | deleteMany | 1 | modules/tasks.controller.ts:485 |
| checklistItem | findFirst | 1 | modules/tasks.controller.ts:439 |
| checklistItem | findMany | 6 | modules/tasks.controller.ts:209, modules/tasks.controller.ts:499 |
| checklistItem | findUnique | 1 | modules/tasks.controller.ts:405 |
| checklistItem | findUniqueOrThrow | 1 | modules/tasks.controller.ts:394 |
| checklistItem | update | 2 | modules/tasks.controller.ts:446, modules/tasks.controller.ts:504 |
| dynamic delegate (all models) | findMany | 1 | store/load.ts:16 |
| invitation | create | 1 | modules/members.controller.ts:257 |
| invitation | delete | 1 | modules/members.controller.ts:220 |
| invitation | deleteMany | 1 | modules/members.controller.ts:291 |
| invitation | findFirst | 4 | modules/members.controller.ts:199, modules/members.controller.ts:218 |
| invitation | findMany | 2 | modules/auth.controller.ts:170, modules/members.controller.ts:130 |
| invitation | findUnique | 1 | modules/auth.controller.ts:150 |
| invitation | groupBy | 1 | modules/projects.controller.ts:237 |
| invitation | update | 3 | modules/auth.controller.ts:177, modules/members.controller.ts:202 |
| llmConfig | findUnique | 1 | services/llm.service.ts:124 |
| llmConfig | upsert | 1 | modules/settings.controller.ts:131 |
| milestone | create | 1 | modules/tasks.controller.ts:662 |
| milestone | delete | 1 | modules/tasks.controller.ts:677 |
| milestone | findMany | 3 | modules/agent.controller.ts:568, modules/tasks.controller.ts:654 |
| milestone | findUnique | 1 | modules/tasks.controller.ts:681 |
| milestone | update | 1 | modules/tasks.controller.ts:669 |
| notification | count | 2 | modules/misc.controller.ts:127, modules/misc.controller.ts:159 |
| notification | create | 1 | services/notifications.service.ts:40 |
| notification | findFirst | 1 | modules/misc.controller.ts:113 |
| notification | findMany | 1 | modules/misc.controller.ts:114 |
| notification | updateMany | 1 | modules/misc.controller.ts:166 |
| project | create | 1 | modules/projects.controller.ts:127 |
| project | delete | 1 | modules/projects.controller.ts:207 |
| project | findUniqueOrThrow | 2 | modules/projects.controller.ts:234, services/dashboard.service.ts:96 |
| project | update | 3 | modules/projects.controller.ts:169, modules/projects.controller.ts:197 |
| projectMember | create | 1 | modules/members.controller.ts:160 |
| projectMember | delete | 1 | modules/members.controller.ts:229 |
| projectMember | findMany | 13 | modules/a2a.controller.ts:96, modules/a2a.controller.ts:103 |
| projectMember | findUnique | 7 | modules/members.controller.ts:158, modules/members.controller.ts:180 |
| projectMember | findUniqueOrThrow | 2 | modules/members.controller.ts:100, modules/projects.controller.ts:61 |
| projectMember | groupBy | 1 | modules/projects.controller.ts:236 |
| projectMember | update | 2 | modules/members.controller.ts:186, modules/projects.controller.ts:189 |
| projectMember | upsert | 2 | modules/a2a.controller.ts:80, modules/auth.controller.ts:172 |
| refreshToken | create | 1 | modules/auth.controller.ts:61 |
| refreshToken | findUnique | 1 | modules/auth.controller.ts:100 |
| refreshToken | update | 1 | modules/auth.controller.ts:109 |
| refreshToken | updateMany | 2 | modules/auth.controller.ts:104, modules/auth.controller.ts:120 |
| reindexJob | create | 1 | search/search.service.ts:380 |
| reindexJob | findFirst | 2 | search/search.service.ts:377, search/search.service.ts:489 |
| reindexJob | findUnique | 2 | modules/search.controller.ts:147, modules/settings.controller.ts:200 |
| reindexJob | update | 5 | search/search.service.ts:398, search/search.service.ts:425 |
| rolePermission | findMany | 1 | services/access.service.ts:25 |
| rolePermission | upsert | 1 | modules/projects.controller.ts:268 |
| searchConfig | create | 1 | search/search.service.ts:72 |
| searchConfig | findUnique | 1 | search/search.service.ts:71 |
| searchConfig | update | 4 | modules/search.controller.ts:99, search/search.service.ts:349 |
| searchIndexState | count | 4 | search/search.service.ts:485, search/search.service.ts:486 |
| searchIndexState | create | 1 | search/search.service.ts:455 |
| searchIndexState | deleteMany | 3 | search/search.service.ts:342, search/search.service.ts:346 |
| searchIndexState | findMany | 2 | search/search.service.ts:298, search/search.service.ts:369 |
| searchIndexState | upsert | 1 | search/search.service.ts:332 |
| searchOutbox | count | 1 | search/search.service.ts:488 |
| searchOutbox | create | 2 | search/outbox.service.ts:15, search/search.service.ts:370 |
| searchOutbox | findMany | 1 | search/search.service.ts:259 |
| searchOutbox | updateMany | 2 | search/search.service.ts:351, search/search.service.ts:461 |
| task | aggregate | 1 | modules/tasks.controller.ts:175 |
| task | count | 1 | modules/members.controller.ts:232 |
| task | create | 1 | modules/tasks.controller.ts:176 |
| task | delete | 1 | modules/tasks.controller.ts:321 |
| task | findFirst | 1 | modules/agent.controller.ts:654 |
| task | findMany | 11 | modules/a2a.controller.ts:213, modules/misc.controller.ts:63 |
| task | findUnique | 5 | modules/a2a.controller.ts:134, modules/misc.controller.ts:142 |
| task | update | 10 | modules/a2a.controller.ts:181, modules/agent.controller.ts:662 |
| taskDependency | deleteMany | 1 | modules/tasks.controller.ts:641 |
| taskDependency | findMany | 1 | modules/tasks.controller.ts:612 |
| taskDependency | upsert | 1 | modules/tasks.controller.ts:624 |
| user | count | 3 | modules/auth.controller.ts:130, modules/auth.controller.ts:153 |
| user | create | 2 | modules/a2a.controller.ts:74, modules/auth.controller.ts:158 |
| user | findMany | 8 | modules/a2a.controller.ts:210, modules/agent.controller.ts:458 |
| user | findUnique | 12 | common/auth.ts:89, modules/a2a.controller.ts:72 |
| user | findUniqueOrThrow | 2 | modules/users.controller.ts:30, modules/users.controller.ts:37 |
| user | update | 2 | modules/auth.controller.ts:157, modules/users.controller.ts:39 |
| workspace | findFirst | 1 | modules/settings.controller.ts:221 |
| workspace | findMany | 3 | search/search.service.ts:237, search/search.service.ts:285 |
| workspace | findUnique | 1 | services/memory.service.ts:52 |
| workspace | findUniqueOrThrow | 1 | modules/memory.controller.ts:89 |
| workspace | update | 1 | modules/memory.controller.ts:106 |

## 2) where 연산자 표

| 연산자 | 예시 파일:줄 |
|---|---|
| `in` | services/task-query.service.ts:54, modules/a2a.controller.ts:210 |
| `not` | modules/members.controller.ts:232, modules/tasks.controller.ts:360 |
| `lt` | services/memory.service.ts:111, modules/agent.controller.ts:223 |
| `lte` | services/task-query.service.ts:59, services/dashboard.service.ts:69 |
| `gt` | modules/tasks.controller.ts:530, modules/agent.controller.ts:321 |
| `gte` | services/task-query.service.ts:59, services/dashboard.service.ts:69 |
| `contains` | services/task-query.service.ts:58, modules/users.controller.ts:77 |
| `AND` | services/memory.service.ts:107, modules/tasks.controller.ts:536 |
| `OR` | services/task-query.service.ts:57, services/memory.service.ts:74 |
| `some` | services/task-query.service.ts:57, modules/agent.controller.ts:458 |
| `none` | modules/users.controller.ts:78 |
| to-one 관계 필터(`project`, `user`, `task`) | modules/a2a.controller.ts:96, services/dashboard.service.ts:69 |
| 복합 유니크 키(`projectId_userId`, `projectId_role_permission`, `taskId_dependsOnId`) | services/access.service.ts:45, modules/tasks.controller.ts:625 |

실제 Prisma `where`에서 `startsWith`, `endsWith`, `notIn`, `mode`, `is`, `isNot`, `every`, `NOT`은 발견되지 않았다. 대소문자 검색은 Prisma `mode`가 아니라 JavaScript의 `toLowerCase()`와 `contains`로 처리한다.

## 3) orderBy / take / skip / cursor / distinct 사용 표

| 형태 | 예시 파일:줄 |
|---|---|
| `orderBy: { field: asc/desc }` 단일 키 | modules/a2a.controller.ts:111, services/dashboard.service.ts:65 |
| `orderBy: [{ ... }, { ... }]` 다중 키 | services/task-query.service.ts:33, services/memory.service.ts:112 |
| 관계 include 안의 `orderBy` | search/search.service.ts:122 |
| `take` | services/task-query.service.ts:33, modules/a2a.controller.ts:111 |
| `cursor` 수동 keyset `where`(Prisma `cursor` 옵션 직접 사용 없음) | services/memory.service.ts:109-114, modules/misc.controller.ts:113-121 |
| `skip`(실제 Prisma 호출 없음; RedisStore 구현 참고) | store/redis-store.ts:240 |
| `distinct`(실제 Prisma 호출 없음; RedisStore 구현 참고) | store/redis-store.ts:228-235 |

## 4) include / select 표

| model | include 또는 select 한 관계·필드 | 중첩 여부 | 예시 파일:줄 |
|---|---|---|---|
| Task | include `participants: true` | 없음 | services/access.service.ts:65, domain/serializers.ts:6 |
| Task | include `dependsOn: true` | 없음 | domain/serializers.ts:7, services/task-query.service.ts:33 |
| Task | include/select `checklist: { select: { done: true } }` | 관계 select 중첩 | domain/serializers.ts:8, modules/projects.controller.ts:79 |
| Task | include `checklist: { orderBy: { order: 'asc' } }` | 관계 orderBy 중첩 | search/search.service.ts:122 |
| Task | include `project: { select: { workspaceId: true } }` | 관계 select 중첩 | search/search.service.ts:122 |
| Task | include `checklist: true`(taskInclude와 병합) | 없음 | search/search.service.ts:613 |
| Task | include `project: { select: { name: true } }` | 관계 select 중첩 | modules/misc.controller.ts:65 |
| Task | select 스칼라(`id`, `projectId`, `title`, `status`, `description`, `assigneeId`, `endDate`, `expectedEndDate`, `boardOrder`, `label`) | 없음 | modules/a2a.controller.ts:213, services/notifications.service.ts:64 |
| ProjectMember | select 스칼라(`projectId`, `role`, `userId`) | 없음 | modules/users.controller.ts:50, modules/members.controller.ts:118 |
| ProjectMember | include `user: true` | 없음 | modules/a2a.controller.ts:96, modules/members.controller.ts:100 |
| ProjectMember | include `project: true` | 없음 | modules/a2a.controller.ts:103, services/access.service.ts:46 |
| ProjectMember | include `user: { include: { absences: true } }` | 중첩 include | modules/users.controller.ts:53, services/dashboard.service.ts:99 |
| ProjectMember | include `project: { select: { id, name } }` | 관계 select 중첩 | modules/users.controller.ts:53 |
| ProjectMember | include `project: { include: { _count: { select: { members, tasks } } } }` | 중첩 include/_count | modules/projects.controller.ts:63, modules/projects.controller.ts:102 |
| User | select 스칼라(`id`, `name`, `kind`) | 없음 | modules/a2a.controller.ts:210, modules/tasks.controller.ts:141 |
| User | include `workspace: true` | 없음 | modules/users.controller.ts:30 |
| User | include `_count: { select: { memberships: true } }` | 중첩 _count | modules/users.controller.ts:80 |
| Workspace | select 스칼라(`id`, `memoryEnabled`) | 없음 | search/search.service.ts:237, services/memory.service.ts:52 |
| AgentConversation | select 스칼라(`id`, `title`) | 없음 | services/memory.service.ts:82 |
| AgentMemory | select 스칼라(`id`) | 없음 | services/memory.service.ts:221 |
| AgentMessage | include `tasks: true, actions: true`(`msgInclude`) | 없음 | modules/agent.controller.ts:103, modules/agent.controller.ts:224 |
| AgentMessage | select 스칼라(`conversationId`) | 없음 | modules/agent.controller.ts:532, modules/agent.controller.ts:619 |
| ChecklistItem | select 스칼라(`id`, `assigneeId`, `done`, `doneAt`) | 없음 | modules/tasks.controller.ts:499, services/dashboard.service.ts:144 |
| ChecklistItem | include `task: { select: { id, projectId } }` | 관계 select 중첩 | modules/tasks.controller.ts:405 |
| Activity | select 스칼라(`id`, `taskId`, `commentBody`, `createdAt`, `payload`) | 없음 | search/search.service.ts:615, services/dashboard.service.ts:145 |
| Activity | include `mentions: true` | 없음 | services/activity.service.ts:36, modules/tasks.controller.ts:545 |
| Activity | include `project: { select: { workspaceId: true } }` | 관계 select 중첩 | search/search.service.ts:160 |
| Project | include `_count: { select: { members: true, tasks: true } }`(ProjectMember의 project include 안) | 중첩 _count | modules/projects.controller.ts:63, modules/projects.controller.ts:102 |
| Project | 관계 select(`id`, `name`, `workspaceId`) | 관계 select 중첩 | modules/users.controller.ts:53, search/search.service.ts:160 |
| AgentKey | include `user: true` | 없음 | common/auth.ts:71 |
| RefreshToken | include `user: true` | 없음 | modules/auth.controller.ts:100 |
| Invitation | include `project: true` | 없음 | modules/auth.controller.ts:150 |

## 5) 특수 표

| 종류 | 파일:줄 | 한 줄 설명 |
|---|---|---|
| `$transaction` 배열 형태 | modules/projects.controller.ts:265, modules/tasks.controller.ts:385 | 여러 쓰기를 하나의 트랜잭션으로 묶음(search.service.ts:453, tasks.controller.ts:504도 있음) |
| `$transaction` 콜백(`tx`) | modules/auth.controller.ts:154 | 초대 수락의 user/invitation/projectMember 작업을 tx로 처리 |
| `$queryRawUnsafe` | services/prisma.service.ts:14, services/prisma.service.ts:15 | SQLite PRAGMA 3개(WAL, busy_timeout, foreign_keys; 16번도 있음) |
| Project 중첩 `create` | modules/projects.controller.ts:139, modules/projects.controller.ts:142 | members와 rolePermissions를 프로젝트 생성과 함께 생성 |
| Task 중첩 `create` | modules/tasks.controller.ts:191, modules/tasks.controller.ts:192 | participants와 checklist를 Task 생성과 함께 생성 |
| Task 중첩 `deleteMany` + `create` | modules/tasks.controller.ts:269 | participants를 삭제한 후 다시 생성 |
| AgentMessage 중첩 `create` | modules/agent.controller.ts:346, modules/agent.controller.ts:347 | tasks와 toolLogs를 메시지 생성과 함께 생성 |
| Activity 중첩 `create` | services/activity.service.ts:34 | mentions를 activity 생성과 함께 생성 |
| `_count` include/select | modules/users.controller.ts:80, modules/projects.controller.ts:63 | User.memberships와 Project.members/tasks의 관계 수 조회 |
| `groupBy` + `_count` | modules/projects.controller.ts:236, modules/projects.controller.ts:237 | role별 멤버와 초대 수 집계 |
| `aggregate` + `_max` | modules/tasks.controller.ts:175, modules/tasks.controller.ts:419 | boardOrder/order 최대값으로 다음 순서 계산 |
| 동적 `delegate.findMany()` | store/load.ts:16 | PrismaClient source의 모든 모델을 Redis로 로드 |
| Prisma 내부 `_runtimeDataModel` | store/meta.ts:43 | 생성된 클라이언트의 모델 메타데이터를 읽어 Redis 메타 정보를 구성 |
| P2002 오류 처리 | services/notifications.service.ts:55 | dedupeKey unique conflict를 null로 처리(Prisma/RedisStore 공용) |

실제 Prisma 호출에서 `$queryRaw`(Unsafe 제외), `$executeRaw`, `increment`, `decrement`, `connect`/`disconnect`, `createMany`는 발견되지 않았다. RedisStore의 해당 지원 구현은 위 집계에서 제외했다.

## 특이점

1. `TaskQueryService`는 동적 `Prisma.TaskWhereInput`에 `OR`, `some`, `contains`, 날짜 범위를 조립하고, DB 조회 후 JavaScript 정렬·offset 커서를 적용한다(`services/task-query.service.ts:53-94`).
2. 스칼라 행만 옮기면 안 되는 관계 로딩이 많다. `taskInclude`, `user.absences`, `project._count`, `agentMessage.tasks/actions` 같은 중첩 include/select가 반복된다(`domain/serializers.ts:5-9`, `modules/users.controller.ts:53,80`, `modules/agent.controller.ts:103`).
3. 트랜잭션은 배열과 콜백 형식이 모두 있고, SQLite 전용 raw PRAGMA와 동적 전체 모델 로딩도 섞여 있다(`modules/auth.controller.ts:154`, `services/prisma.service.ts:14-16`, `store/load.ts:16`). 또한 `prismaProvider`가 `STORE=redis`일 때 같은 `this.prisma` 호출 지점을 `RedisStore`로 연결한다(`services/prisma.service.ts:30-37`).
