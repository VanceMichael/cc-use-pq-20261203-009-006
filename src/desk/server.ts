import { createServer,type IncomingMessage,type ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import { actualClock, authorize, DeskError, missing,type Clock } from '../model.js';
import { Journal, fingerprint } from '../storage/journal.js';
import { commands } from './commands.js';
import { queries } from './queries.js';
import * as input from './input.js';

const bodyCap=128*1024;

async function receive(request:IncomingMessage) {
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type']??'')) {
        request.resume();
        throw new DeskError(415,'media','此入口使用 application/json');
    }
    const chunks:Buffer[]=[];
    let received=0;
    for await (const part of request) {
        const bytes=Buffer.isBuffer(part)?part:Buffer.from(part);
        received+=bytes.length;
        if (received<=bodyCap) {
            chunks.push(bytes);
        }
    }
    if (received>bodyCap) {
        throw new DeskError(413,'body_size','请求太大');
    }
    let parsed:unknown;
    try {
        parsed=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
    } catch {
        throw new DeskError(400,'json','请求不是有效的 UTF-8 JSON');
    }
    return input.record(parsed);
}

function send(response:ServerResponse,status:number,value:unknown) {
    const data=JSON.stringify(value);
    response.writeHead(status,{
        'content-type':'application/json; charset=utf-8',
        'content-length':Buffer.byteLength(data),
        'cache-control':'no-store',
    });
    response.end(data);
}

function pathKey(match:RegExpMatchArray) {
    try {
        return match[1]?input.id(decodeURIComponent(match[1])):'';
    } catch (error) {
        if (error instanceof URIError) {
            throw new DeskError(400,'path_encoding','路径编码不合法');
        }
        throw error;
    }
}

export function desk(file:string,clock:Clock=actualClock,onError?:(error:unknown)=>void) {
    const journal=new Journal(file);
    const server=createServer({requestTimeout:15000,headersTimeout:10000},async (request,response)=>{
        try {
            const url=new URL(request.url??'/','http://127.0.0.1');
            if (request.method==='GET' && ['/', '/health', '/healthz'].includes(url.pathname)) {
                const {version}=journal.read(()=>null);
                send(response,200,{ok:true,version});
                return;
            }
            if (request.headers.origin) {
                throw new DeskError(403,'origin','工作台仅接收本机业务客户端的直接访问');
            }
            const actor=input.actor(request.headers);
            const now=clock.now();
            if (request.method==='GET') {
                for (const query of queries) {
                    const match=url.pathname.match(query.path);
                    if (!match) {
                        continue;
                    }
                    authorize(actor,...query.roles);
                    const key=pathKey(match);
                    const result=journal.read(state=>query.view(state,url.searchParams,now,key,journal,actor));
                    send(response,200,result);
                    return;
                }
            } else if (request.method==='POST') {
                for (const command of commands) {
                    const match=url.pathname.match(command.path);
                    if (!match) {
                        continue;
                    }
                    authorize(actor,command.role);
                    const key=pathKey(match);
                    const reqKey=input.id(request.headers['idempotency-key'],'请求编号');
                    const data=await receive(request);
                    const subject=key || input.optional(data.id,v=>input.id(v)) || 'desk';
                    const digest=fingerprint({operation:command.name,key,data});
                    const result=journal.write({actor,key:reqKey,digest,operation:command.name,subject,at:now},
                        state=>command.process(state,data,actor,now,key));
                    send(response,200,result);
                    return;
                }
            } else {
                throw new DeskError(405,'method','此服务仅接受 GET 与 POST');
            }
            missing('endpoint','无法找到该操作');
        } catch (error) {
            if (response.destroyed||response.headersSent) {
                return;
            }
            if (error instanceof DeskError) {
                send(response,error.status,{code:error.code,message:error.message});
                return;
            }
            onError?.(error);
            const busy=(error as {errcode?:number}).errcode===5;
            send(response,busy?503:500,{code:busy?'busy':'internal',message:'暂时无法完成办理，可用原请求编号重试'});
        }
    });
    server.once('close',()=>journal.close());
    return server;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
    const port=input.whole(Number(process.env.PORT??3000),'服务端口',1,65535);
    const store=process.env.DESK_FILE??'var/lessons.sqlite3';
    desk(store,actualClock,error=>console.error(error)).listen(port,'127.0.0.1',()=>{
        console.log('团课履约台在本机启动，端口 '+port);
    });
}
