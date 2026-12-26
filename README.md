# Al Anees Procurement

A locally hosted procurement application. The database, uploaded files, and
backups stay on the computer running the app; they are not part of this source
repository.

## Requirements

- Node.js 24 or newer
- macOS for the included double-click launchers; other platforms can use the
  terminal commands below

## Start the application

On macOS, double-click **Start on Mac.command**. The first run installs the
locked dependencies and builds the web app. Keep the Terminal window open
while using the app; it opens at <http://localhost:4600>.

Or start it from a terminal:

```sh
cd app
npm ci
npm run build
npm start
```

The app listens on `127.0.0.1` by default. On first use, create the
administrator login, then create accounts for team members.

## Daily workflow

1. Import `Daily_Upload.xlsx` from **Data Import** and review the preview.
2. Select items in **Purchase Plan** and create an enquiry.
3. Enter supplier replies and a final price in **My Enquiries**, then submit
   for approval.
4. The buyer's head or the HOD reviews requests in **Approvals**.
5. In **Purchase Orders**, mark an approved request ready, create the PO in
   SAP, and record its number.

The local database does not sync between computers. Use one computer for live
work and back it up regularly.

## Data and backups

The database and uploaded files are stored in `app/data/`, which is intentionally
ignored by Git. Back up the data regularly and keep backups private: they
contain supplier information and procurement costs.

On macOS, **Back up on Mac.command** creates a local backup. Backup encryption
and cloud-copy settings are documented by the backup utility when configured.
Never commit database files, backups, backup passwords, or encryption keys.

## Development

```sh
cd app
npm ci
npm run build
```

- `server/` contains the API, database rules, import parsing, and purchase-plan
  logic.
- `web/src/` contains the React application.
- `backup/` at the repository root contains backup and restore utilities.

The server supports `PORT`, `HOST` (default `127.0.0.1`), and `DATA_DIR`
environment variables.
