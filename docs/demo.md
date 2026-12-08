# Demo videos

See KubeResolve handle real incidents before you install it. The videos use a purpose-built test workload ([testing.md](testing.md)) and show the Slack messages, the approval flow and the incident timeline as they happen.

**Playlist:** [KubeResolve on YouTube](https://youtube.com/playlist?list=PLa5Sc-lRubMc&si=Q6yOFb5m89MSG8oY)

| # | Video | What it shows |
|---|---|---|
| 1 | [Introduction and the policy](https://youtu.be/oxA8R42Bu8w?si=-e2lPim7WR_nxozO) | What KubeResolve is, why it was built, and a walk through the policy that drives every decision |
| 2 | [Automatic restart](https://youtu.be/ZUJkB_kHmu8?si=BbN1eKjw2hThaVYW) | A crash loop is diagnosed and restarted automatically, then verified |
| 3 | [Rollback](https://youtu.be/0sM2ORoaM7M?si=Am4P0mm-Gd2LY9Kb) | A bad rollout is rolled back after approval, and the refusal when there is nothing to roll back to |
| 4 | [Scale up](https://youtu.be/SSO2S5ynMb0?si=GVKJx0SMVXXouwMH) | A CPU-saturated workload is scaled up after approval in Slack |
| 5 | [Notify only](https://youtu.be/pF_gBhErykY?si=IW02Fv2twxyZWNSA) | Actions without automated actions set are still reported with all analysis in Slack |
| 6 | [Investigate from Slack](https://youtu.be/imDLUux7new?si=XB-Q2cLRvpvKag-O) | Starting an investigation with the `/investigate` command |

To try the same scenarios yourself, follow [testing.md](testing.md). To run KubeResolve on your own cluster, start with [runbook.md](runbook.md).
