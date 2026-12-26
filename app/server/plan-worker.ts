import { parentPort } from 'node:worker_threads';
import { connect } from './db.ts';
import { rebuildPlan } from './plan.ts';
const db = connect();
const meta = rebuildPlan(db);
db.close();
parentPort!.postMessage(meta);
