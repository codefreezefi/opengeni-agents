### Store the codefreeze-geni private key

Save the downloaded private key as a local file named `codefreeze-geni.pem`.

Read the whole file into the Actions secret. Do not escape the newlines in the
key, and do not paste a single-line or Base64 representation.

```sh
gh secret set GENI_APP_PRIVATE_KEY \
  --org codefreezefi \
  --visibility all \
  < codefreeze-geni.pem
```

The secret keeps the original `-----BEGIN ... PRIVATE KEY-----` and `-----END ...
PRIVATE KEY-----` lines, and all the newlines in between. The workflow passes the
secret value directly to `actions/create-github-app-token`.
