---
name: api-joint-debug
description: Check API contract consistency between documentation and implementation.
---

# Example skill: API joint debugging

> Example skill: demonstrates the standard SKILL.md format.

## When to use

After frontend and backend API development, quickly verify requests, responses and error codes match.

## Inputs

- API document or OpenAPI URL.
- Frontend page URL.
- Test account and permissions.

## Prerequisites

- Backend service is running.
- Frontend is configured with the API proxy.
- Test account can log in.

## Steps

1. Open the API document and check path, method, parameters and response structure one by one.
2. Log in to the frontend with the test account and open browser DevTools Network panel.
3. Trigger API calls from the page and record requests and responses.
4. Compare the document against real responses and list differences.
5. Verify error codes one by one: missing parameter, unauthorized, resource not found.
6. Report differences to the owning developer and re-verify after fixes.

## Output

A joint debugging record containing:

- API list and pass status.
- Differences, owner and fix status.
- Remaining risks.

## Checklist

- [ ] All API paths and methods match.
- [ ] Request parameters match the document.
- [ ] Success response structure matches.
- [ ] Error codes and messages match.
- [ ] Unauthorized scenario returns 403.

## Example

Joint-debug `GET /api/users`: document returns `{ list, total }`, actual response is `{ items, count }`; record the difference and align to the document structure.
