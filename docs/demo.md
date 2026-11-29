# Demo videos

See KubeResolve handle real incidents before you install it. The videos use a purpose-built test workload ([testing.md](testing.md)) and show the Slack messages, the approval flow and the incident timeline as they happen.

**Playlist:** [KubeResolve on YouTube](PLAYLIST_LINK)

| # | Video | What it shows |
|---|---|---|
| 1 | [Introduction and the policy](VIDEO_1_LINK) | What KubeResolve is, why it was built, and a walk through the policy that drives every decision |
| 2 | [Automatic restart](VIDEO_2_LINK) | A crash loop is diagnosed and restarted automatically, then verified |
| 3 | [Scale up](VIDEO_3_LINK) | A CPU-saturated workload is scaled up after approval in Slack |
| 4 | [Rollback](VIDEO_4_LINK) | A bad rollout is rolled back after approval, and the refusal when there is nothing to roll back to |
| 5 | [Investigate from Slack](VIDEO_5_LINK) | Starting an investigation with the `/investigate` command |

To try the same scenarios yourself, follow [testing.md](testing.md). To run KubeResolve on your own cluster, start with [runbook.md](runbook.md).
