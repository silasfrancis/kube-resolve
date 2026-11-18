# CI: build and push the chaos app

File: `.github/workflows/chaos-app.yaml`. It builds `apps/chaos-app` and pushes two images to Docker Hub, for `linux/amd64` and `linux/arm64`
(the VM is ARM64, GitHub's runners are amd64, so the arm64 build runs under QEMU and is slower):

The versions are computed on every run from the latest git tag (default `v1.0.0`): `MAJOR.MINOR.(PATCH + commits since the tag)`.
Two images are pushed for each run:

| Image | Build args |
|---|---|
| `<your Docker Hub user>/chaos-app:<version>` | `VERSION=<version>` |
| `<your Docker Hub user>/chaos-app:<version>-fault` | `VERSION=<version>-fault`, `FAULTY=true` |

When it runs: on a push to `main` that touches `apps/chaos-app/**` or the workflow file, and by hand from the Actions tab (Run workflow).
Nothing else is built or tested here.

## Settings (repository Settings, Secrets and variables, Actions)

| Name | Kind | Value |
|---|---|---|
| `DOCKERHUB_USERNAME` | **Variable** (read as `vars.`) | your Docker Hub username |
| `DOCKERHUB_TOKEN` | **Secret** | an access token made in Docker Hub with permission Read and Write; not your password |

The workflow never prints them. A pull request from a fork gets no secrets, and this workflow does not run on pull requests anyway.

## Things to know

- CI does not build or load anything into kind. The image names in `k8s/manifests/workloads/` are set by hand to the tags CI pushed
  (`<user>/chaos-app:<version>` for the good image, `<user>/chaos-app:<version>-fault` for the faulty one used by `chaos-app-bad-rollout`).
- The branch filter is `main`. If your default branch has another name, change `branches` in the workflow.
- The action versions (`checkout` v6, `setup-qemu` v4, `setup-buildx` v4, `login` v4, `build-push` v7) are the major versions I found in a recent dependency-update pull request,
  not on the official release pages. The file passes `actionlint`; I could not run it on GitHub.
