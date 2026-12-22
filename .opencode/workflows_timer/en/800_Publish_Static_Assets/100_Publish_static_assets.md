Publish Static Assets

Publish local static assets (a zip file or a folder) to a target path under the static website root and record the upload history:

- API: `POST /api/static-upload`, authenticated by a user JWT (`Authorization: Bearer <JWT>`); local scripts may omit it.
- Target path: pass `--path` for the publish root path under the static site root (e.g. `demo/site`); leave empty for the site root.
- Site selection: `--site` accepts a static site ID, name or prefix; omit to use the default static site.
- Remote server: pass `--url http://<host>:<port>`, defaults to `DEVFLOW_URL` or the local server address.

Use the bundled script in the same folder:

```powershell
# Publish a folder (zipped automatically, then uploaded and extracted)
node "<script path>" --dir "<local static folder>" --path "<publish root path>" --token "<user JWT>"

# Publish an existing zip
node "<script path>" --zip "<local zip file>" --path "<publish root path>" --token "<user JWT>"
```

After finishing, report the upload result (site path, file count, size). The record also appears in the Upload Records section of the Static Websites page.
