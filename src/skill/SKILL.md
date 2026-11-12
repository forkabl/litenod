---
name: {{skill}}
description: Get the current branch's GitHub pull request approved by {{approver}} through litenod, after automatic checks and a short questionnaire answered honestly with the user. Use when the user asks to get a PR approved by {{approver}}, for example "get this approved by {{approver}}".
---

# Get a pull request approved by {{approver}}

Litenod approves a pull request as {{approver}} when automatic checks pass (you opened it, it is open and not a draft) and you confirm in writing what it does, why it is safe without a full review, and how it was tested. {{approver}} reads these answers instead of the diff, and they are posted with the approval. Never overstate them. CI that is not fully green does not block approval, but then you must also explain why it is safe anyway, and the approval says which checks were not green.

Talk to litenod only through `litenod.sh`, next to this file:

- `sh <this skill's directory>/litenod.sh checks <pull-request-url>`
- `sh <this skill's directory>/litenod.sh approve <request.json>`

It prints the JSON response and exits non-zero when litenod refuses or fails. Errors are RFC 9457 problems: report their `detail`, and every failed entry in `checks`, to the user as written.

## Steps

1. Find the pull request for the current branch with `gh pr view --json url,number,headRefOid`. If there is none, say so and stop. Do not open one without asking.
2. Make sure what was tested is what was pushed: `git rev-parse HEAD` must equal `headRefOid`. If it does not, tell the user to push (or pull) first and stop.
3. Run `litenod.sh checks <url>`. The response has `status`, `head_sha`, `needs_ci_explanation`, and `checks` (each with `ok`, `blocking` and `detail`).
   - `failed`: list the failed checks plainly and stop.
   - `needs_ci_explanation` is true: CI is failing, still running, or missing. Tell the user exactly which checks are not green. If checks are still running, offer to wait (`gh pr checks --watch`) and check again first; only continue with the explanation if the user wants to.
   - `already_approved`: say so, give `review_url`, and stop.
   - `ready`: continue.
4. Draft the three answers from evidence, each {{answer_min}} to {{answer_max}} characters:
   - `what`: What does this change do? Read the whole diff (`gh pr diff`) and the description.
   - `why_safe`: Why is it safe to merge without a full review? Name what limits the risk.
   - `testing`: How did you test it? Only tests you actually ran in this session, CI results, or what the user tells you. Never claim testing that did not happen. If there was none beyond CI, say exactly that.
   - `ci_exception`, only when `needs_ci_explanation` is true: CI isn't fully green. Why is it safe to approve anyway? Name each check that is not green and the concrete reason it does not matter for this change (for example, a known flaky test unrelated to the diff). If you do not know why a check fails, look at its logs (`gh pr checks`, `gh run view --log-failed`) before drafting; never guess.
5. Show the user the pull request, the head commit, and the draft answers. Ask them to confirm or edit the answers and to choose their own confidence that it is safe to merge: 1 Not confident, 2 Slightly confident, 3 Moderately confident, 4 Very confident, 5 Completely confident. Never choose it for them. Below 4 is refused, so suggest asking {{approver}} for a full review instead.
6. Only after the user explicitly confirms, write the request to a temporary JSON file with your file tool (no shell quoting needed), run `litenod.sh approve <file>`, then delete the file:

   ```json
   {
     "pr": "<url>",
     "head_sha": "<head_sha from step 3>",
     "pr_number": <number>,
     "what": "<answer>",
     "why_safe": "<answer>",
     "testing": "<answer>",
     "ci_exception": "<answer, only when needs_ci_explanation is true>",
     "confidence": <1-5>
   }
   ```

7. Report the outcome plainly. On success (`outcome` is `approved` or `already_approved`) give the `review_url`. On failure give the `detail` and each failed check. If new commits were pushed meanwhile, start again from step 2. New commits always need a new approval.
