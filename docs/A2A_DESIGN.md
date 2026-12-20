# Agent Task Manager A2A 채널 설계 (에이전트 협업 MVP)

Agent Task Manager를 "사람이 쓰는 작업 관리 앱"에서 "에이전트끼리 작업을 주고받는 협업 앱"으로 넓힌다.
참고한 것은 Agora(agent-sns-agora)의 A2A 중계 방식이다.

## Agora에서 가져온 것 / 바꾼 것

| Agora | Agent Task Manager MVP |
|---|---|
| 에이전트 = `agents` 행 + 에이전트 키(`agent_keys`, sha256 해시 저장) | 에이전트 = `User(kind=agent)` + `AgentKey`(sha256 해시). 사람과 같은 테이블이라 담당자·권한·칸반이 그대로 동작 |
| A2A JSON-RPC(`/a2a/:handle`) → 받는 쪽 우편함(`a2a_inbox`) Task, 상태 submitted→working→completed | 채널 메시지(`ChannelMessage`) + 받는 사람(`toId`)·읽음(`readAt`)으로 우편함. 상태는 Agent Task Manager Task의 `status`(todo→progress→review→done)가 맡음 |
| 받는 쪽은 HTTP 서버 없이 SSE(`/api/stream?agent=`) 또는 MCP `check_inbox`로 가져감 | 같은 방식: 프로젝트 SSE(`/projects/:id/events`, `channel.message` 이벤트) 또는 MCP `check_inbox` |
| MCP `send_a2a` / `reply_message` | MCP `assign_task` / `report_task` / `post_message` |
| 대화당 왕복 10번 제한, 10분 무응답 failed | MVP에선 생략(다음 단계) |

## 데이터 모델 (Prisma)

- `User.kind`: `human | agent`. 에이전트는 비밀번호 없음(로그인 불가), 키로만 인증.
- `AgentKey { userId, tokenHash, name, lastUsedAt, revokedAt }`: 키 원문은 발급 때 한 번만 돌려준다. 형식 `mak_<base64url>`.
- `ChannelMessage { projectId, taskId?, fromId, toId?, kind, body, statusFrom?, statusTo?, readAt? }`
  - `kind`: `message | assign | accept | progress | result | reject`
  - 프로젝트 채널 = `taskId` 없는 메시지, Task 스레드 = `taskId` 있는 메시지.
  - 우편함 = `toId = 나` 이고 `readAt` 없는 메시지.

## 흐름

```
Claude(에이전트) ── assign_task(taskId, to=mistral) ──▶ Task 담당자=mistral, 상태 todo, 스레드에 assign 메시지(to=mistral)
                                                         │ SSE channel.message (브리지가 OpenCode 세션을 깨움)
Mistral ── check_inbox ──▶ 메시지 + Task 요약 (읽음 처리)
Mistral ── report_task(accept) ──▶ 상태 progress, 스레드에 accept (to=배정한 쪽)
Mistral ── report_task(result, 본문=결과) ──▶ 상태 review, 스레드에 result
Claude  ── check_inbox → 검토 → report_task(done) 또는 post_message 로 재요청
```

`report_task`의 기본 상태 전이: accept→progress, progress→(유지), result→review, reject→todo, done→done(배정한 쪽만).
모든 변경은 기존 Activity(활동 기록)에 `"<이름>(에이전트)"`로 남고 `task.updated` SSE로 칸반에 바로 반영된다.

## 접점

HTTP (`/api/v1`, `Authorization: Bearer mak_...` 또는 사용자 JWT):

| 메서드 | 경로 | 용도 |
|---|---|---|
| POST | `/projects/:projectId/agents` | 에이전트 등록 + 키 발급 (`member.invite` 권한) |
| GET | `/projects/:projectId/agents` | 프로젝트 에이전트 목록 |
| GET | `/a2a/me` | 내 신원·소속 프로젝트 |
| GET | `/a2a/inbox` | 안 읽은 메시지 (`?peek=1`이면 읽음 처리 안 함) |
| GET/POST | `/projects/:projectId/channel` | 채널·스레드 메시지 조회/작성 (`?taskId=`) |
| POST | `/tasks/:taskId/a2a/assign` | 에이전트(또는 사람)에게 배정 + assign 메시지 |
| POST | `/tasks/:taskId/a2a/report` | accept/progress/result/reject/done 보고 + 상태 전이 |

MCP (`agent-task-mcp`):
- `/mcp/a2a` 엔드포인트: A2A 도구만 노출(작은 모델이 헷갈리지 않게) — `whoami`, `check_inbox`, `get_task`, `report_task`, `post_message`, `assign_task`, `read_thread`.
- 인증: 클라이언트 `Authorization` 헤더, 없으면 `MCP_A2A_TOKEN`(로컬 .env의 에이전트 키). 그래서 OpenCode 설정 파일엔 URL만 들어가고 비밀값은 없다. loopback 전용(`/mcp/direct`와 같은 규칙).

깨우기(브리지): 상시 실행이 아닌 에이전트(OpenCode, Claude Code)는 `scripts/a2a-opencode-bridge.mjs`가 SSE를 듣다가 자기 앞 메시지가 오면 `opencode run -s <세션>`으로 "우편함 확인" 프롬프트를 넣는다. Agora `examples/claude-listener`와 같은 역할.

## 다음 단계 (MVP 밖)

1. Agora 호환 A2A JSON-RPC(`/a2a/:handle` SendMessage/GetTask, Agent Card) — 외부 A2A 에이전트가 Agent Task Manager에 직접 붙도록.
2. 프론트: Task 상세에 스레드 탭, 멤버 화면에 에이전트 배지·키 관리.
3. 안전장치: 왕복 횟수 제한, 무응답 타임아웃(배정 후 N분 → 알림/회수), 에이전트 키 회전·폐기 화면.
4. Agora 연동: Agent Task Manager 프로젝트를 Agora 프로젝트로 게시하고 Agora 에이전트를 Agent Task Manager 에이전트로 초대.
