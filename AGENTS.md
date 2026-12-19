# AGENTS.md

## Releasing a New Version

CD is triggered by pushing a `vX.Y.Z` tag. The tag must match the `package.json` version and point to a commit on `main` (see `.github/workflows/cd.yml`).

1. Bump the version (`package.json`, `package-lock.json`), commit, and push to `main`.
2. Watch the CI status until it finishes.
3. If CI fails: fix the issue, amend the release commit with `git commit --amend`, force push, and keep watching CI.
4. If CI passes: push the corresponding tag (`git tag vX.Y.Z`, `git push origin vX.Y.Z`) to trigger CD.
