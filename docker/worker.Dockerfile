# The always-on worker (settled decision D3), as one container (M14).
#
# Vercel cannot host it: it is a long-running process that runs the sweeps, alerts,
# reports, retention, the shadow copy and (from M15) the Stripe sync. Railway, Fly,
# Render or a small VM can run this image as it is.
#
#   docker build -f docker/worker.Dockerfile -t dripmetric-worker .
#   docker run --env-file prod.env dripmetric-worker
#
# One stage on purpose: the workspace packages resolve through pnpm's symlinks into
# each package's dist/, and a slimmer multi-stage copy would have to recreate that
# layout by hand. The size cost is a few hundred MB; the correctness cost of getting
# the copy wrong is a worker that starts and cannot import its own code.
FROM node:22.12.0-bookworm-slim

ENV NODE_ENV=production
# pnpm at exactly the version in package.json's "packageManager". Not corepack: the
# corepack bundled with Node 22.12 carries npm's old signing keys and refuses to
# verify pnpm ("Cannot find matching keyid") — found by building this image (M14).
RUN npm install -g pnpm@10.28.0

WORKDIR /app
COPY . .

# Only the worker and what it imports. --frozen-lockfile: the image is built from the
# lockfile CI tested, or not at all.
RUN pnpm install --frozen-lockfile --filter "@dripmetric/worker..." \
 && pnpm --filter "@dripmetric/worker..." build

# Never as root: a compromised dependency in the worker should not own the container.
USER node
CMD ["node", "apps/worker/dist/main.js"]
