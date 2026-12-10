import { isManagedKnowledgeImport } from "./knowledge-imports.js";

// Both the personal page and the member MCP must use the same publication
// rule. A raw OpenViking write can exist before indexing is confirmed.
export function publishedKnowledgeReads(knowledge, store) {
  function knownTitle(spaceId, name) {
    if (!isManagedKnowledgeImport(name)) return name;
    return store.publishedKnowledgeTitle(spaceId, name, knowledge.bindingForSpace(spaceId)?.scope);
  }
  return {
    async list(spaceId, query) {
      const data = await knowledge.list(spaceId,query);
      if (data.state !== "ready") return data;
      // 先判定发布状态、再给可显示资料使用 40 条展示名额（Issue #363）
      return {...data,files:data.files.flatMap(file=>{
        if (!isManagedKnowledgeImport(file.name)) return [file];
        const title=knownTitle(spaceId,file.name);
        return title ? [{...file,title}] : [];
      }).slice(0,40)};
    },
    async read(spaceId,name) {
      if (!knownTitle(spaceId,name)) return {state:"missing"};
      const data=await knowledge.read(spaceId,name);
      const title=knownTitle(spaceId,name);
      return title ? {...data,title} : {state:"missing"};
    }
  };
}
