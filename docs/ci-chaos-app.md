# CI: build and push the chaos app

File: `.github/workflows/chaos-app.yaml`. It builds `apps/chaos-app` and pushes two images to Docker Hub, for `linux/amd64` and `linux/arm64`
(the VM is ARM64, GitHub's runners are amd64, so the arm64 build runs under QEMU and is slower):

| Image | Build args |
|---|---|
| `<your Docker Hub user>/chaos-app:1.0.0` | `VERSION=1.0.0` |
| `<your Docker Hub user>/chaos-app:1.1.0-faulty` | `VERSION=1.1.0-faulty`, `FAULTY=true` |

When it runs: on a push to `main` that touches `apps/chaos-app/**` or the workflow file, and by hand from the Actions tab (Run workflow).
The tags are fixed, so every run overwrites them. Nothing else is built or tested here.

## Secrets (repository Settings, Secrets and variables, Actions, New repository secret)

| Name | Value |
|---|---|
| `DOCKERHUB_USERNAME` | your Docker Hub username |
| `DOCKERHUB_TOKEN` | an access token made in Docker Hub (Account settings, Personal access tokens) with permission Read and Write; not your password |

Use `${{ secrets.* }}` only; the workflow never prints them. A pull request from a fork gets no secrets, and this workflow does not run on pull requests anyway.

## Things to know

- The manifests in `k8s/manifests/workloads/` still use the local image name `kube-resolve/chaos-app` (the one `task ... load` builds and loads into kind).
  Pushing to Docker Hub does not change that. To make the cluster pull from Docker Hub instead, the image lines would change to `<user>/chaos-app:<tag>`; say so if you want that.
- The branch filter is `main`. If your default branch has another name, change `branches` in the workflow.
- The action versions (`checkout` v6, `setup-qemu` v4, `setup-buildx` v4, `login` v4, `build-push` v7) are the major versions I found in a recent dependency-update pull request,
  not on the official release pages. The file passes `actionlint`; I could not run it on GitHub.
