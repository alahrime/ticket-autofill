// Jest globalSetup: readies the Postgres server in TEST_DATABASE_URL (an owner or superuser URL) for the api tests.
// Makes the app role if missing, then rebuilds myopic_template with every migration; each test file copies it
// (@shop/pg-testing's freshDb).
import { prepareTemplate } from '@shop/pg-testing';

export default async function pgSetup(): Promise<void> {
  const url = process.env['TEST_DATABASE_URL'];
  if (!url) throw new Error('Set TEST_DATABASE_URL (see shop-web/tools/pg-local.sh)');
  await prepareTemplate(url);
}
