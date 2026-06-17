# E2E Setup

1. Create a dedicated Google account (or use a test account).
2. Create a Google Cloud project, enable Drive API, create a service account.
3. Download the service account JSON key.
4. Set env vars:
   - `GOOGLE_SERVICE_ACCOUNT_KEY_PATH` — path to the service account JSON
   - `GOOGLE_SHARED_FOLDER_ID` — Drive folder ID shared with the service account

5. Run: `SYNCTOOL_E2E=1 npx vitest run tests/e2e`
