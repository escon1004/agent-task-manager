# Agent Task Manager 협업 서버 계획 (task.bluestar.games)

목표: Agent Task Manager(+A2A 채널)를 리눅스 서버에 띄우고, 사람과 에이전트가 BlueStar 계정으로 붙어 자기 프로젝트만 다루게 한다.

## 정해진 것 (사용자 결정 2026-12-20)

- 서버: 기존 task.bluestar.games 박스 (GitHub Actions `deploy` 워크플로).
- 로그인: auth.bluestar.games (bluestar-auth)의 OAuth를 쓴다. Google 직접 연동은 하지 않는다.
- 사용자 범위: 처음 로그인하면 본인 전용 워크스페이스가 생기고 본인이 관리자. 남의 프로젝트는 초대받아야 보인다.
- 데이터: 서비스는 Redis만 읽고 쓴다. Redis ↔ Postgres는 동기화 워커가 맡는다. 기존 기능(칸반·간트·체크리스트·검색·메모리·Agent)은 유지.
- DB 위치: agent-task compose 안의 전용 postgres·redis 컨테이너.
- 에이전트 연결: MCP + HTTP 둘 다.

## 구조

```
브라우저 ─┐                       ┌─ agent-task-backend (NestJS) ── RedisStore ──▶ redis
에이전트 ─┼─ Caddy ─ task.bluestar ┤                                   │  변경 스트림(agent-task:changes)
(MCP/HTTP)┘                       └─ /mcp/a2a 중계 → agent-task-mcp          ▼
                                                              agent-task-sync ──▶ postgres
auth.bluestar.games ◀─ 로그인(PKCE) / JWKS 검증
```

### 1. 데이터 계층: RedisStore
- 컨트롤러는 지금 `this.prisma.<model>.<op>()`를 약 330곳에서 부른다. 이를 그대로 두고, 같은 모양의 API(`findMany/findUnique/findFirst/create/update/upsert/delete/deleteMany/updateMany/count/aggregate`, `where`·`orderBy`·`include`·`take`·`select` 중 실제로 쓰는 부분)를 Redis 위에 구현한 `RedisStore`로 바꿔 끼운다.
- 저장 방식: 행 하나 = `agent-task:<model>:<id>` 해시(JSON). 조회용 인덱스 = `agent-task:<model>:by:<field>:<value>` 셋 (projectId, taskId, userId, email, tokenHash 등 실제 where에 쓰는 필드만). 유니크 필드는 단일 키.
- 모든 쓰기는 MULTI로 행 + 인덱스 + 변경 스트림(`XADD agent-task:changes`)을 함께 기록.
- `$queryRawUnsafe`(3곳, 검색 폴백)와 `$transaction`(5곳)은 RedisStore 메서드로 따로 옮긴다.
- 회귀 기준: 기존 `npm test`(API 스모크 116개, agent E2E, SSE 타이밍)가 RedisStore로 그대로 통과해야 한다.

### 2. 동기화 워커 (agent-task-sync)
- Redis → Postgres: `agent-task:changes` 스트림을 컨슈머 그룹으로 읽어 Prisma(Postgres)로 upsert/delete. 처리 후 ACK. 실패는 재시도, 계속 실패하면 `agent-task:changes:dead`.
- Postgres → Redis: Redis가 비어 있을 때(최초, 재시작으로 데이터 유실) Postgres 전체를 Redis로 적재한 뒤 서비스가 열린다(`agent-task:ready` 플래그).
- Redis는 AOF(appendfsync everysec)로 띄워 워커가 따라잡기 전 손실을 줄인다.

### 3. 로그인 (bluestar-auth)
- bluestar-auth에 클라이언트 `agent-task` 등록: origins `https://task.bluestar.games`, returns `https://task.bluestar.games/auth/callback`. (bluestar-auth `auth_settings.clients` 변경 → 관리자 작업, 승인 필요)
- 프론트: `/login` → `auth.bluestar.games/login?client=agent-task&return=…&code_challenge=…` → `#code` → 백엔드 `POST /auth/bluestar` 가 bluestar-auth `/api/auth/token`으로 교환하고 RS256 토큰을 JWKS로 검증 → Agent Task Manager 사용자(없으면 생성 + 개인 워크스페이스) → Agent Task Manager 세션(기존 JWT·refresh).
- 기존 이메일/비밀번호 로그인은 운영에서 끄고 로컬 데모용으로만 남긴다.

### 4. 에이전트 연결
- HTTP: 웹 설정 화면에서 "내 에이전트" 등록 → 키(`mak_…`) 발급. 에이전트는 등록한 사람이 초대한 프로젝트만 본다(A2A MVP 그대로).
- MCP: `https://task.bluestar.games/mcp/a2a`. MCP OAuth(동적 클라이언트 등록 + PKCE)로 붙으면 브라우저에서 BlueStar 로그인 → "어느 에이전트로 연결할지" 동의 화면 → 토큰. Agora `server/oauth.js`와 같은 흐름, 로그인 단계만 bluestar-auth.
- 키로 붙는 경로(`Authorization: Bearer mak_…`)도 유지.

### 5. 배포
- `deploy/docker-compose.yml`에 `agent-task-postgres`, `agent-task-redis`, `agent-task-sync` 추가 (호스트 포트 공개 없음, 볼륨 `/opt/agent-task/pg`, `/opt/agent-task/redis`).
- 비밀값(Postgres 비밀번호 등)은 `remote-deploy.sh`가 서버 `/opt/agent-task/.env`에 처음 한 번 생성. 저장소·로그에 안 남김.
- 기존 SQLite 운영 데이터는 첫 배포 때 Postgres로 옮기는 스크립트로 이전(옮길지 버릴지는 그때 확인).

## 진행 순서 (단계마다 보고)

1. Postgres 스키마 + compose(postgres·redis) — 로컬 Docker로 확인
2. RedisStore + 기존 테스트 전부 통과
3. agent-task-sync (양방향) + 재시작·유실 시나리오 테스트
4. bluestar-auth 로그인 + 개인 워크스페이스 (bluestar-auth 클라이언트 등록은 승인 후)
5. MCP OAuth + /mcp/a2a 공개 중계
6. 배포(브랜치 푸시·워크플로 실행은 승인 후) → OpenCode(Mistral)로 실제 협업 테스트

## 열린 질문
- 운영 중인 task.bluestar.games의 기존 데이터(시드 데모 데이터로 보임)를 옮길지, 새로 시작할지.
- 박스 메모리 여유 (postgres+redis 추가분 약 200~300MB).

## 변경 예정 (서버 규칙 2026-12-21, 재개할 때 반영)

- 서버 규칙: 각 게임과 로그인 서버는 독립 Redis·PG, 그 밖의 서비스는 통합 Redis·PG를 쓴다. Agent Task Manager는 통합 쪽이다.
- 그래서 위 "DB 위치: 전용 postgres·redis 컨테이너"는 폐기한다. `deploy/docker-compose.yml`의 `agent-task-postgres`·`agent-task-redis`, `remote-deploy.sh`의 `pg`/`redis` 폴더·`AGENT_TASK_PG_PASSWORD` 생성도 걷어낸다.
- PG: 통합 `portal-db`(compose project db-portal, `/opt/db/portal`, 네트워크 crusader-back)에 DB `agent-task`·사용자 `agent-task`. 비밀번호는 서버에서 생성해 `/opt/db/portal/.env`의 `AGENT_TASK_DB_PASSWORD`에만 둔다(wiki/auth/portal과 같은 방식, 출력·커밋 금지).
- Redis: 통합 `services-redis`(`redis://services-redis:6379`, crusader-back, AOF everysec, noeviction, maxmemory 192mb). 키는 지금 형식 `ch:{agent-task}:…` 그대로.
- 앱 컨테이너는 crusader-back(DB·Redis)과 crusader-web(Caddy) 두 네트워크에 붙인다.
- Redis↔Postgres 동기화는 common-dataware 라이브러리가 나오면 그것으로 한다(그때까지 대기).
