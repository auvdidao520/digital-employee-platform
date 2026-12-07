import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { declaredArtifacts, maxArtifactBytes, verifiedTextArtifact } from "./output-artifacts.mjs";

export function localOutputReader(folder, native) {
  if (process.platform!=="linux" || !folder || !isAbsolute(folder)) return null;
  const directoryFlags=constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_DIRECTORY;
  const fileFlags=constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK;
  let workspace, rootFd, byTask;
  try {
    workspace=realpathSync(folder);
    byTask=native.prepare("SELECT workdir FROM tasks WHERE id=?");
    // Pin the configured root once, walking from '/' without following links
    // in any ancestor. Later reads never reopen the root by its pathname.
    rootFd=openSync("/",directoryFlags);
    for (const component of workspace.split("/").filter(Boolean)) {
      const next=openSync("/proc/self/fd/"+rootFd+"/"+component,directoryFlags);
      closeSync(rootFd);
      rootFd=next;
    }
  } catch {
    if (rootFd!==undefined) closeSync(rootFd);
    return null;
  }

  function forReport(report, requestedId) {
    if (report?.state!=="result" || typeof report.taskId!=="string" || !/^t[1-9][0-9]{0,6}$/.test(report.taskId)) return [];
    const workdir=join(workspace,"tasks",report.taskId);
    if (byTask.get(report.taskId)?.workdir!==workdir) return [];
    const candidates=declaredArtifacts(report).filter(item=>requestedId===undefined || item.id===requestedId);
    if (!candidates.length) return [];
    const result=[], dirs=[];
    try {
      for (const name of ["tasks",report.taskId,"dep-exports"]) {
        dirs.push(openSync("/proc/self/fd/"+(dirs.at(-1) ?? rootFd)+"/"+name,directoryFlags));
      }
      for (const spec of candidates) {
        let fd;
        try {
          fd=openSync("/proc/self/fd/"+dirs.at(-1)+"/"+spec.name,fileFlags);
          const stats=fstatSync(fd);
          if (!stats.isFile() || stats.nlink!==1 || stats.size>maxArtifactBytes) continue;
          const storage=Buffer.allocUnsafe(maxArtifactBytes+1);
          let size=0;
          while (size<storage.length) {
            const n=readSync(fd,storage,size,storage.length-size,size);
            if (!n) break;
            size+=n;
          }
          if (size>maxArtifactBytes) continue;
          const payload=storage.subarray(0,size);
          if (!verifiedTextArtifact(payload,spec.digest)) continue;
          result.push({...spec,size,...(requestedId===undefined ? {} : {contents:payload.toString("base64")})});
        } catch { /* Missing, replaced, symlink or non-public file. */ }
        finally { if (fd!==undefined) closeSync(fd); }
      }
    } catch { /* A deleted or symlinked directory is not a valid publication. */ }
    finally { for (const fd of dirs.reverse()) closeSync(fd); }
    return result;
  }
  return {forReport,close:()=>closeSync(rootFd)};
}
