# App layer, built on the server by deploy/remote-deploy.sh: only a COPY on top of the dependency image
# (nothing is compiled or installed there). app/ is the checked-out source plus the dist folders built in Actions.
ARG DEPS
FROM agent-task-deps:${DEPS}
COPY app/ /app/
