import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { dirname } from 'node:path';
import { mkdirSync } from 'node:fs';
import { conflict, emptyState, type Actor, type Minute, type State } from '../model.js';

interface Cursor {
    version:number;
    payload:string;
    checksum:string;
}

interface Receipt {
    actor:string;
    role:string;
    key:string;
    digest:string;
    operation:string;
    subject:string;
    version:number;
    at:Minute;
    result:string;
}

function sorted(value:unknown):unknown {
    if (Array.isArray(value)) {
        return value.map(sorted);
    }
    if (value && typeof value==='object') {
        return Object.fromEntries(Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0)
            .map(([key,item])=>[key,sorted(item)]));
    }
    return value;
}

export function fingerprint(value:unknown) {
    return checksum(JSON.stringify(sorted(value)));
}

function checksum(value:string) {
    return createHash('sha256').update(value).digest('hex');
}

function parse(row:Cursor):State {
    if (checksum(row.payload)!==row.checksum) {
        throw new Error('业务快照校验失败');
    }
    return JSON.parse(row.payload) as State;
}

export interface RequestIdentity {
    actor:Actor;
    key:string;
    digest:string;
    operation:string;
    subject:string;
    at:Minute;
}

export class Journal {
    private readonly db:DatabaseSync;

    constructor(file:string) {
        if (file!==':memory:') {
            mkdirSync(dirname(file),{recursive:true,mode:0o700});
        }
        this.db=new DatabaseSync(file);
        this.db.exec(`
            PRAGMA busy_timeout=2000;
            PRAGMA journal_mode=WAL;
            PRAGMA synchronous=FULL;
            CREATE TABLE IF NOT EXISTS operational_state (
                singleton INTEGER PRIMARY KEY CHECK (singleton=1),
                version INTEGER NOT NULL,
                payload TEXT NOT NULL,
                checksum TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS receipts (
                actor TEXT NOT NULL,
                role TEXT NOT NULL,
                key TEXT NOT NULL,
                digest TEXT NOT NULL,
                operation TEXT NOT NULL,
                subject TEXT NOT NULL,
                version INTEGER NOT NULL UNIQUE,
                at INTEGER NOT NULL,
                result TEXT NOT NULL,
                PRIMARY KEY(actor,role,key)
            );
            CREATE INDEX IF NOT EXISTS audit_subject ON receipts(subject,version);
        `);
        const initial=JSON.stringify(emptyState());
        this.db.prepare('INSERT OR IGNORE INTO operational_state VALUES(1,0,?,?)')
            .run(initial,checksum(initial));
        parse(this.cursor());
    }

    private cursor() {
        return this.db.prepare('SELECT version,payload,checksum FROM operational_state WHERE singleton=1').get() as unknown as Cursor;
    }

    read<T>(reader:(state:State,version:number)=>T) {
        const row=this.cursor();
        return {version:row.version,result:reader(parse(row),row.version)};
    }

    write<T>(request:RequestIdentity, action:(state:State)=>T) {
        this.db.exec('BEGIN IMMEDIATE');
        try {
            const prior=this.db.prepare('SELECT * FROM receipts WHERE actor=? AND role=? AND key=?')
                .get(request.actor.id,request.actor.role,request.key) as unknown as Receipt | undefined;
            if (prior) {
                if (prior.digest!==request.digest) {
                    conflict('request_reused','相同请求编号对应的内容已经变化');
                }
                this.db.exec('COMMIT');
                return {version:prior.version,replayed:true,result:JSON.parse(prior.result) as T};
            }
            const old=this.cursor();
            const state=parse(old);
            const result=action(state);
            const payload=JSON.stringify(state);
            const version=old.version+1;
            this.db.prepare('UPDATE operational_state SET version=?,payload=?,checksum=? WHERE singleton=1')
                .run(version,payload,checksum(payload));
            this.db.prepare('INSERT INTO receipts VALUES(?,?,?,?,?,?,?,?,?)')
                .run(request.actor.id,request.actor.role,request.key,request.digest,
                    request.operation,request.subject,version,request.at,JSON.stringify(result));
            this.db.exec('COMMIT');
            return {version,replayed:false,result};
        } catch (error) {
            this.db.exec('ROLLBACK');
            throw error;
        }
    }

    audit(after:number,limit:number,subject?:string) {
        const cols='version,at,actor,role,operation,subject';
        const found=subject
            ? this.db.prepare('SELECT '+cols+' FROM receipts WHERE subject=? AND version>? ORDER BY version LIMIT ?')
                .all(subject,after,limit+1)
            : this.db.prepare('SELECT '+cols+' FROM receipts WHERE version>? ORDER BY version LIMIT ?')
                .all(after,limit+1);
        const rows=found.slice(0,limit);
        return {rows,next:found.length>limit?rows.at(-1)?.version:null};
    }

    close() {
        this.db.close();
    }
}
