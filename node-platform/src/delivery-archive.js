import { declaredArtifacts,maxArtifactBytes,verifiedTextArtifact } from "../../tools/dep-connector-poc/output-artifacts.mjs";

const spaceQuota=25*1024*1024;
export const deliveryArchiveMigration=`
  CREATE TABLE delivery_archive_files(
    intent_id INTEGER NOT NULL REFERENCES dispatch_results(intent_id),
    artifact_id TEXT NOT NULL CHECK(length(artifact_id)=64),
    name TEXT NOT NULL,
    digest TEXT NOT NULL CHECK(length(digest)=64),
    content BLOB NOT NULL CHECK(length(content)<=65536),
    PRIMARY KEY(intent_id,artifact_id)
  ) STRICT;
`;

function matchFiles(entries,expected) {
  if (entries.length!==expected.length || !expected.length) return false;
  const byId=new Map(entries.map(file=>[file.id,file]));
  return expected.every(({id,name,digest})=>{
    const file=byId.get(id);
    return file?.name===name && file.digest===digest;
  });
}

export function deliveryArchiveCompleteLookup(db) {
  const copies=db.prepare("SELECT artifact_id AS id,name,digest,content FROM delivery_archive_files WHERE intent_id=?");
  return (intentId,expected)=>{
    const entries=copies.all(intentId);
    return matchFiles(entries,expected) &&
      entries.every(row=>verifiedTextArtifact(Buffer.from(row.content),row.digest));
  };
}

export function deliveryArchiveStore(db,transaction) {
  const report=db.prepare(`
    SELECT r.summary,r.draft,i.member_id AS memberId,i.binding_generation AS generation
    FROM dispatch_intents i JOIN dispatch_results r ON r.intent_id=i.id
    WHERE i.space_id=? AND i.id=?`);
  const controls=db.prepare(`
    SELECT 1 FROM spaces s JOIN dispatch_intents i ON i.space_id=s.id
    JOIN vika_bindings b ON b.member_id=i.member_id AND b.generation=i.binding_generation
    JOIN dispatch_destinations d ON d.intent_id=i.id JOIN dispatch_acceptances a ON a.intent_id=i.id
    WHERE s.id=? AND s.owner_id=? AND i.id=? AND b.state='pending_verification' AND b.binding_key=?
      AND d.bridge_port=? AND d.bridge_binding=? AND a.bridge_binding=d.bridge_binding`);
  const used=db.prepare(`SELECT COALESCE(SUM(length(c.content)),0) AS bytes FROM delivery_archive_files c
    JOIN dispatch_intents i ON i.id=c.intent_id WHERE i.space_id=?`);
  const metadata=db.prepare("SELECT artifact_id AS id,name,digest,length(content) AS size FROM delivery_archive_files WHERE intent_id=?");
  const bytes=db.prepare("SELECT content FROM delivery_archive_files WHERE intent_id=? AND artifact_id=?");
  const add=db.prepare("INSERT INTO delivery_archive_files VALUES(?,?,?,?,?)");
  const archiveIsVerified=deliveryArchiveCompleteLookup(db);
  return {
    deliveryArchiveForSpace(spaceId,intentId,fileId) {
      return transaction(()=>{
        const source=report.get(spaceId,intentId);
        if(!source)return null;
        const expected=declaredArtifacts(source),meta=metadata.all(intentId);
        if(!meta.length)return null;
        if(!matchFiles(meta,expected))return {state:"unavailable"};
        if(fileId===null)return archiveIsVerified(intentId,expected) ?
          {state:"ready",archived:true,files:meta.map(({id,name,size})=>({id,name,size}))} : {state:"unavailable"};
        const file=meta.find(item=>item.id===fileId);
        if(!file)return {state:"missing"};
        const data=Buffer.from(bytes.get(intentId,fileId).content);
        return verifiedTextArtifact(data,file.digest) ?
          {state:"ready",archived:true,name:file.name,bytes:data} : {state:"unavailable"};
      },"read");
    },
    saveDeliveryArchive(principal,intentId,approval,files) {
      if(!Array.isArray(files)||files.length<1||files.length>5||
         files.some(file=>!file||typeof file!=="object"))return "invalid";
      return transaction(()=>{
        const {spaceId,accountId}=principal;
        if(!approval || approval.spaceId!==spaceId ||
           !controls.get(spaceId,accountId,intentId,approval.bindingKey,approval.port,approval.expectedBinding)) return "missing";
        const source=report.get(spaceId,intentId);
        if(!source || source.memberId!==approval.memberId || source.generation!==approval.generation)return "missing";
        const expected=declaredArtifacts(source);
        if(!matchFiles(files,expected) || files.some(file=>!Buffer.isBuffer(file.bytes)||
          file.bytes.length>maxArtifactBytes||!verifiedTextArtifact(file.bytes,file.digest)))return "invalid";
        const existing=metadata.all(intentId);
        if(existing.length)return archiveIsVerified(intentId,expected) ? "already-archived" : "unavailable";
        const total=files.reduce((sum,file)=>sum+file.bytes.length,0);
        if(used.get(spaceId).bytes+total>spaceQuota)return "limit";
        for(const file of files)add.run(intentId,file.id,file.name,file.digest,file.bytes);
        return "archived";
      });
    }
  };
}
