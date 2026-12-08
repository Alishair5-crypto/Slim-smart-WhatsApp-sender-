'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {Client}=require('pg');
async function main(){
  const url=process.env.TEST_DATABASE_URL;
  if(!url)throw new Error('TEST_DATABASE_URL is required; DATABASE_URL is never accepted.');
  if(url===(process.env.DATABASE_URL||''))throw new Error('Refusing DATABASE_URL.');
  if(process.env.TEST_DATABASE_CONFIRM!=='I_UNDERSTAND_THIS_IS_A_DISPOSABLE_TEST_DATABASE')throw new Error('Disposable database confirmation is required.');
  const parsed=new URL(url);
  if(/cold-snow-88686129/i.test(parsed.hostname)||!/test|sandbox|ci/i.test(decodeURIComponent(parsed.pathname.slice(1))))throw new Error('Refusing a non-disposable or protected database.');
  const relative=process.argv[2];
  if(relative!=='migrations/006_tenant_updated_at.sql')throw new Error('Only the reviewed additive migration 006 is allowed by this helper.');
  const sql=fs.readFileSync(path.join(process.cwd(),relative),'utf8');
  const client=new Client({connectionString:url,ssl:process.env.TEST_DATABASE_SSL==='disable'?false:{rejectUnauthorized:false}});
  await client.connect();
  try{await client.query('BEGIN');await client.query(sql);await client.query('COMMIT');process.stdout.write('Applied '+relative+' to the explicitly confirmed disposable database.\n')}
  catch(error){await client.query('ROLLBACK').catch(()=>{});throw error}
  finally{await client.end()}
}
main().catch(error=>{process.stderr.write('Test migration failed: '+error.message+'\n');process.exitCode=1});
