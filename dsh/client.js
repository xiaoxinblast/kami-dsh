window.__ModuleLoader__.load({
  id: "kami-dsh",
  chunk: "client.workbench-state.js",
  factory() {
    const resourceFields = [
      { field: "styleGuides", purpose: "style-guide", label: "风格指南", placeholder: "rules/style.md" },
      { field: "terms", purpose: "terms", label: "术语", placeholder: "glossary.xlsx" },
      { field: "translationMemories", purpose: "tm", label: "翻译记忆", placeholder: "resources/tm.xlsx" },
      { field: "references", purpose: "reference", label: "参考资料", placeholder: "references/story.md" }
    ];
    function linkedPaths(config, purpose, libraryId) {
      const field = resourceFields.find((item) => item.purpose === purpose)?.field;
      return (config[field] || []).filter((path) => !libraryId || (config.libraryFiles || []).some((item) => item.path === path && item.purpose === purpose && item.libraryId === libraryId));
    }
    function resourceSelection(config = {}, libraries = []) {
      return Object.fromEntries(resourceFields.map(({ field, purpose }) => [field, (config[field] || []).filter((path) => {
        const link = (config.libraryFiles || []).find((item) => item.path === path && item.purpose === purpose);
        return !link || libraries.find((item) => item.id === link.libraryId)?.enabled !== false;
      })]));
    }
    function libraryPriorityChanges(libraries, id, direction) {
      const ordered = [...libraries].sort((a, b) => Number(a.priority) - Number(b.priority));
      const index = ordered.findIndex((item) => item.id === id), target = index + direction;
      if (![1, -1].includes(direction) || index < 0 || target < 0 || target >= ordered.length) return [];
      [ordered[index], ordered[target]] = [ordered[target], ordered[index]];
      return ordered.map((item, position) => ({ id: item.id, priority: position + 1 }));
    }
    function chooseBatch(files, selectedId = "", manual = false) {
      if (manual && selectedId) return selectedId;
      const sorted = [...files].sort((a, b) => String(b.updatedAt || b.createdAt || "").localeCompare(String(a.updatedAt || a.createdAt || "")));
      return (sorted.find((file) => ["running", "queued"].includes(file.runState)) || sorted[0])?.batchId || "";
    }
    function batchLabel(file, status) {
      const id = String(file.batchId || file.id || "");
      return [file.filename || file.title || id, status, id && `#${id.slice(0, 8)}`].filter(Boolean).join(" · ");
    }
    function skillLabel(skill, projectName, projectId) {
      return skill.name?.startsWith(`${skill.locale} · `) && skill.name.endsWith(projectId)
        ? `${projectName} · v${skill.version || 1}` : skill.name || `v${skill.version || 1}`;
    }
    function excludedReviewRows(report) {
      return (report?.rejected?.unmatched?.length || 0) + (report?.rejected?.ambiguous?.length || 0);
    }
    function finalReviewStatus(current) {
      if (excludedReviewRows(current?.report)) return "部分终稿待修正";
      return current?.complete ? "已关联人工终稿" : "待 memoQ 审校";
    }
    function editingLocked(run) {
      return !run || ["running", "queued"].includes(run.runState) || run.workflow?.writeBusy === true || run.workflow?.qaRetryBusy === true
        || ["aiQa", "qualityReport", "termSurvey"].some((stage) => ["in_progress", "waiting"].includes(run.workflow?.[stage]?.status));
    }
    function proofreadRetryable(item) {
      return item.selected !== false && !item.accepted && !item.retryTranslationReason && item.status === "done" && Boolean(item.translation?.trim())
        && item.result?.stages?.translation?.status === "completed" && item.result.stages.proofreading?.status !== "completed";
    }
    function qaRetryStage(item, includeOptional = true) {
      if (item.selected === false || item.accepted || item.retryTranslationReason || item.status !== "done" || !item.translation?.trim()) return null;
      const stages = item.result?.stages, qa = item.result?.aiQa;
      if (stages && stages.proofreading?.status !== "completed") return null;
      if (stages && !["completed", "optional"].includes(stages.localQa?.status)) return "localQa";
      if (qa?.fallbackReason || qa?.status === "not_run") return "modelQa";
      return includeOptional && stages?.localQa?.status === "optional" ? "localQa" : null;
    }
    function qaRetryable(item, includeOptional = true) {
      return Boolean(qaRetryStage(item, includeOptional));
    }
    function qaLabel(segment) {
      if (segment.accepted && segment.result?.humanReview?.source === "external-review-import") return "memoQ 人工终稿";
      const qa = segment.result?.aiQa || {};
      if (qa.fallbackReason) return "QA 未完成";
      if (["completed", "passed", "review"].includes(qa.status) && qa.used && Number.isFinite(qa.score)) return `模型 QA · ${qa.score}`;
      if (segment.result?.stages) {
        const stages = segment.result.stages;
        if (stages.localQa?.status === "optional") return "校对完成 · 可手动 QA";
        return stages.proofreading?.status !== "completed" ? "校对未完成" : stages.localQa?.status !== "completed" ? "待本地 QA" : "校对完成 · 规则检查";
      }
      if (qa.status === "deterministic_only") return "规则检查";
      const score = qa.score ?? segment.result?.qaScore;
      return qa.used && Number.isFinite(score) ? `模型 QA · ${score}` : "尚未执行 QA";
    }
    function qaSummary(run, pending = false) {
      const translated = (run.segments || []).filter((segment) => segment.selected !== false && segment.status === "done" && segment.translation?.trim());
      const labels = translated.map(qaLabel), model = labels.filter((label) => label.startsWith("模型 QA · ")).length, rules = labels.filter((label) => label === "规则检查" || label === "校对完成 · 规则检查").length, human = labels.filter((label) => label === "memoQ 人工终稿").length;
      const proofread = labels.filter(label => label === "校对完成 · 可手动 QA").length;
      const incomplete = translated.length - model - rules - human - proofread, busy = pending || ["in_progress", "waiting"].includes(run.workflow?.aiQa?.status);
      const label = busy ? pending || run.workflow.aiQa.status === "in_progress" ? "正在处理" : "等待中"
        : labels.includes("QA 未完成") || (incomplete > 0 && model + rules > 0) ? "QA 未完成"
        : human > 0 && human === translated.length ? "memoQ 人工终稿" : rules > 0 && rules === translated.length ? "规则检查" : translated.length && !incomplete ? "已完成" : "尚未执行 QA";
      return { model, rules, human, incomplete, busy, label };
    }
    function issuesOf(segment) {
      const issues = segment.result?.qa?.issues || segment.result?.issues || segment.result?.aiQa?.issues || [];
      return [...issues, ...(segment.error ? [{ severity: "error", message: segment.error }] : []),
        ...(segment.retryTranslationReason && segment.retryTranslationReason !== segment.error ? [{ severity: "error", message: segment.retryTranslationReason }] : []),
        ...(segment.result?.aiQa?.fallbackReason ? [{ severity: "warning", message: segment.result.aiQa.fallbackReason }] : [])];
    }
    function reportScore(report) {
      if (report.fallbackReason || (report.segments || []).some((segment) => segment.fallbackReason || segment.aiQaFallbackReason)) return null;
      if (report.sourceKind === "batch" && (!(report.segments || []).length || report.segments.some((segment) =>
        !Number.isFinite(segment.qaScore) || ["", "not_run", "deterministic_only"].includes(segment.aiQaStatus || "")))) return null;
      return Number.isFinite(report.scores?.overall) ? report.scores.overall : null;
    }
    function segmentFailed(segment) {
      return ["error", "failed"].includes(segment?.status) || Boolean(segment?.retryTranslationReason);
    }
    function reviewPage(segments, { filter = "all", query = "", offset = 0, selectedId = "" } = {}) {
      const search = query.trim().toLocaleLowerCase();
      const rows = segments.map((segment, index) => ({ segment, number: index + 1 })).filter(({ segment, number }) => segment.draft && segment.id === selectedId ||
        (filter === "all" || (filter === "issues" ? issuesOf(segment).length : filter === "failed" ? segmentFailed(segment) : !segment.translation?.trim()))
        && (!search || `${number}\n${segment.id}\n${segment.source}\n${segment.translation || ""}`.toLocaleLowerCase().includes(search)));
      const start = Math.max(0, Math.min(Math.floor(offset / 20) * 20, Math.max(0, Math.floor((rows.length - 1) / 20) * 20)));
      const items = rows.slice(start, start + 20);
      return { items, total: rows.length, offset: start, selected: items.find(({ segment }) => segment.id === selectedId) || items[0] };
    }
    function resourcePage(paths, { folder = "", query = "", offset = 0, compilations } = {}) {
      const search = query.trim().toLocaleLowerCase(), entries = new Map(), matching = [];
      for (const path of paths) {
        if (!path.startsWith(folder) || (search && !path.toLocaleLowerCase().includes(search))) continue;
        matching.push(path);
        const rest = path.slice(folder.length), slash = rest.indexOf("/");
        const directory = !search && slash >= 0, key = directory ? folder + rest.slice(0, slash + 1) : path;
        if (directory && entries.has(key)) { entries.get(key).count++; entries.get(key).paths.push(path); }
        else entries.set(key, { path: key, name: directory ? rest.slice(0, slash) : search ? path : rest, folder: directory, count: 1, paths: [path] });
      }
      const rows = [...entries.values()].sort((a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name));
      const start = Math.max(0, Math.min(offset, Math.max(0, Math.floor((rows.length - 1) / 20) * 20)));
      const items = rows.slice(start, start + 20);
      if (compilations) for (const entry of items) {
        const states = entry.paths.map((path) => compilations.get(path)), ready = states.filter((item) => item?.status === "ready").length;
        const errors = states.filter((item) => item?.status === "error").map((item) => item.error);
        entry.compilation = { ready, total: entry.paths.length, error: errors.join("\n"),
          status: ready === entry.paths.length ? "ready" : errors.length ? "error" : states.some((item) => !item) ? "checking" : "pending" };
      }
      return { items, total: rows.length, offset: start, paths: matching };
    }
    function promotionReady(evaluation, gate, candidateId) {
      return Boolean(candidateId && evaluation?.challengerSkillId === candidateId && evaluation.decision === "promote" && evaluation.report?.promotable === true
        && gate?.latestRun?.skillId === candidateId && gate.latestRun.decision === "pass" && gate.assets?.coverage?.valid === true);
    }
    function skillStrategyText(skill, baseline) {
      const fields = [
        ["prompting.additionalInstruction", "执行指导"], ["prompting.additionalRules", "附加规则"],
        ["prompting.preserveMeaningBeforeFluency", "优先保留原意"], ["prompting.useNeighborContext", "使用相邻语境"], ["prompting.useApprovedAssetsOnly", "只采用已批准资产"],
        ["context.includePreviousSegments", "前文句段"], ["context.includeNextSegments", "后文句段"], ["context.includeDocumentMetadata", "使用文档信息"],
        ["qa.enabled", "启用 QA"], ["qa.minimumScore", "QA 最低分"], ["qa.maximumRevisionAttempts", "最大修订次数"], ["qa.blockOnHardError", "硬错误阻断"]
      ];
      for (const [key, label] of [["requiredTerms", "术语"], ["translationMemory", "翻译记忆"], ["qaCases", "QA 案例"], ["styleProfile", "风格规范"], ["referenceMaterials", "参考资料"]]) {
        fields.push([`retrieval.${key}.enabled`, `启用${label}`], [`retrieval.${key}.limit`, `${label}条数`]);
      }
      const value = (item, path) => path.split(".").reduce((result, key) => result?.[key], item?.strategy);
      const display = (item) => item === undefined ? "未设置" : Array.isArray(item) ? item.join("；") || "无" : typeof item === "boolean" ? item ? "是" : "否" : String(item);
      const lines = fields.filter(([path]) => value(skill, path) !== undefined && (!baseline || JSON.stringify(value(skill, path)) !== JSON.stringify(value(baseline, path))))
        .map(([path, label]) => `${label}：${baseline ? `${display(value(baseline, path))} → ` : ""}${display(value(skill, path))}`);
      return [skill?.strategy?.instruction || skill?.instruction || "", ...lines].filter(Boolean).join("\n") || (baseline ? "与生效版本相同" : "未记录策略内容");
    }
    /** 把模型服务和工作台连接的底层英文错误换成用户能看懂的提示。 */
    function friendlyError(message) {
      const text = String(message || "");
      if (/Insufficient Balance|insufficient_quota|余额不足|\b402\b/iu.test(text)) return "模型账户余额不足，请充值或切换模型后重试";
      if (/Failed to fetch|fetch failed|network|ECONN|ECONNRESET|socket hang up/iu.test(text)) return "工作台连接中断，请刷新页面后重试";
      if (/timeout|timed out|超时/iu.test(text)) return "模型服务响应超时，请稍后重试";
      return text;
    }

    function newView(workspace = "", projectId = "") {
      return { workspace, projectId, files: [], tasks: [], knownFiles: false, newBatches: [], selectedId: "", manual: false, run: null, drafts: {}, exports: {},
        pendingSelection: null, operations: {}, sections: {}, loadSerial: 0,
        logs: { level: "", search: "", runtime: [], thinking: [], settings: null, stats: null, texts: {}, loading: false, error: "" } };
    }
    class WorkbenchModel {
      constructor({ sessionId, call, prompt, modelCatalog, selectModel, visible = true }) {
        this.sessionId = sessionId; this.call = call; this.prompt = prompt; this.visible = visible; this.connected = false;
        this.modelCatalog = modelCatalog; this.selectModel = selectModel;
        this.workspace = null; this.projects = []; this.scopes = new Map(); this.view = newView();
        this.epoch = 0; this.refreshSerial = 0; this.listeners = new Set(); this.connection = { pending: false, error: "" };
      }
      subscribe(callback) { this.listeners.add(callback); return () => this.listeners.delete(callback); }
      emit() { for (const callback of this.listeners) callback(); }
      capture() { return { epoch: this.epoch, view: this.view }; }
      valid(token) { return this.visible && token.epoch === this.epoch && token.view === this.view; }
      setVisible(value) { if (this.visible !== value) { this.visible = value; this.epoch++; this.refreshSerial++; this.emit(); } }
      body(extra = {}, token = this.capture()) { return { projectId: token.view.projectId, locale: "zh-CN", ...extra }; }
      path(path, extras = {}, token = this.capture()) { return `${path}?${new URLSearchParams(this.body(extras, token))}`; }
      async request(operation, token = this.capture()) {
        if (!this.valid(token)) throw new Error("操作所属的会话或工作区已切换");
        const value = await this.call(this.sessionId, { ...operation, ...(token.view.workspace ? { expectedWorkspace: token.view.workspace } : {}) });
        if (!this.valid(token)) throw new Error("操作所属的会话或工作区已切换");
        return value;
      }
      invoke(path, method = "GET", body, token = this.capture()) { return this.request({ path, method, ...(body === undefined ? {} : { body }) }, token); }
      async perform(key, callback, replace = false) {
        const token = this.capture();
        if (!this.visible || (!replace && token.view.operations[key]?.pending)) return { ok: false };
        const operation = { pending: true, error: "", message: "" };
        token.view.operations[key] = operation; this.emit();
        try {
          const value = await callback(token);
          if (!this.valid(token) || token.view.operations[key] !== operation) return { ok: false };
          operation.message = typeof value === "string" ? value : "";
          return { ok: true, value };
        } catch (error) {
          if (this.valid(token) && token.view.operations[key] === operation) operation.error = friendlyError(error.message);
          return { ok: false, error };
        } finally {
          operation.pending = false;
          if (this.valid(token)) this.emit();
        }
      }
      async refresh() {
        if (!this.visible) return;
        const serial = ++this.refreshSerial;
        this.connection.pending = !this.workspace; this.emit();
        try {
          const state = await this.call(this.sessionId, { action: "workspace" });
          if (!this.visible || serial !== this.refreshSerial) return;
          const key = `${state.workspace}\0${state.config?.projectId || ""}`;
          if (key !== this.scopeKey) {
            this.epoch++; this.scopeKey = key;
            if (!this.scopes.has(key)) this.scopes.set(key, newView(state.workspace, state.config?.projectId || ""));
            this.view = this.scopes.get(key);
          }
          this.workspace = state; this.connected = true; this.connection = { pending: false, error: "" }; this.emit();
          const token = this.capture();
          if (!this.projects.length || !state.config?.projectId) {
            const value = await this.request({ path: "/api/projects" }, token);
            this.projects = value.projects || []; this.emit();
          }
          if (!token.view.projectId) return;
          await this.perform("task-list", async (current) => {
            const [files, tasks] = await Promise.all([
              this.invoke(this.path("/api/batch/files", {}, current), "GET", undefined, current),
              this.invoke(this.path("/api/tasks", { limit: 100 }, current), "GET", undefined, current)
            ]);
            if (!this.valid(current) || serial !== this.refreshSerial) return;
            const previousIds = new Set(current.view.files.map((file) => file.batchId));
            if (current.view.knownFiles) current.view.newBatches = [...new Set([...current.view.newBatches, ...(files.files || []).filter((file) => !previousIds.has(file.batchId)).map((file) => file.batchId)])];
            current.view.knownFiles = true;
            current.view.files = files.files || []; current.view.tasks = Array.isArray(tasks) ? tasks : tasks.items || [];
            const selected = chooseBatch(current.view.files, current.view.selectedId, current.view.manual);
            if (selected !== current.view.selectedId) { current.view.selectedId = selected; current.view.run = null; }
            current.view.newBatches = current.view.newBatches.filter((id) => id !== selected && current.view.files.some((file) => file.batchId === id));
            this.emit();
            if (selected) await this.loadRun(current, selected);
          }, true);
        } catch (error) {
          if (this.visible && serial === this.refreshSerial) { this.connected = false; this.connection = { pending: false, error: error.message }; this.emit(); }
        }
      }
      async loadRun(token = this.capture(), id = token.view.selectedId) {
        const serial = ++token.view.loadSerial;
        try {
          const value = await this.invoke(this.path(`/api/batch/run/${encodeURIComponent(id)}`, {}, token), "GET", undefined, token);
          if (this.valid(token) && token.view.selectedId === id && serial === token.view.loadSerial) { token.view.run = value.run || value; this.emit(); }
        } catch (error) { if (this.valid(token)) throw error; }
      }
      async loadLogs(token = this.capture()) {
        const logs = token.view.logs;
        logs.loading = true; logs.error = ""; this.emit();
        try {
          const [runtime, thinking] = await Promise.all([
            this.invoke(this.path("/api/logs", { level: logs.level || "", search: logs.search || "", limit: 200 }, token), "GET", undefined, token),
            this.invoke(this.path("/api/logs/thinking", { search: logs.search || "", limit: 100 }, token), "GET", undefined, token)
          ]);
          if (!this.valid(token)) return;
          logs.runtime = runtime.entries || []; logs.settings = runtime.settings || null;
          logs.thinking = thinking.entries || []; logs.stats = thinking.stats || null;
        } catch (error) {
          if (this.valid(token)) logs.error = friendlyError(error.message);
        } finally {
          logs.loading = false;
          if (this.valid(token)) this.emit();
        }
      }
      async loadThinkingText(id, token = this.capture()) {
        const value = await this.invoke(`/api/logs/thinking/${encodeURIComponent(id)}`, "GET", undefined, token);
        if (!this.valid(token)) return;
        token.view.logs.texts[id] = value.entry?.text || "";
        this.emit();
      }
      clearLogCache(scope) {
        return this.perform("logs-clear", async (token) => {
          await this.request({ action: "logs", scope }, token);
          await this.loadLogs(token);
          return "已清空";
        }, true);
      }
      async activate(id) {
        delete this.view.operations.save;
        this.view.selectedId = id; this.view.run = null; this.view.manual = true; this.view.pendingSelection = null; this.emit();
        this.view.newBatches = this.view.newBatches.filter((value) => value !== id);
        if (id) return this.perform("task-load", (token) => this.loadRun(token, id), true);
      }
      async select(id) {
        if (id === this.view.selectedId) { this.view.manual = true; return; }
        if (this.dirty()) { this.view.pendingSelection = id; this.emit(); return; }
        return this.activate(id);
      }
      cancelSelection() { this.view.pendingSelection = null; this.emit(); }
      async confirmSelection(save) {
        const token = this.capture(), next = token.view.pendingSelection;
        if (next === null) return;
        if (save) { const result = await this.save(); if (!result?.ok || !this.valid(token)) return; }
        else delete token.view.drafts[token.view.selectedId];
        if (this.valid(token)) return this.activate(next);
      }
      dirty(id = this.view.selectedId) { return Object.keys(this.view.drafts[id] || {}).length > 0; }
      draftNotice() { return this.dirty() ? this.view.pendingSelection === null ? "draft" : "switch" : ""; }
      displayRun() {
        const run = this.view.run;
        if (!run) return null;
        const drafts = this.view.drafts[run.batchId] || {};
        return { ...run, segments: (run.segments || []).map((segment) => {
          return Object.hasOwn(drafts, segment.id) ? { ...segment, translation: drafts[segment.id], draft: true, accepted: false,
            result: { ...segment.result, issues: [], qa: null, qaScore: null, aiQa: { status: "not_run", used: false, score: null } } } : segment;
        }) };
      }
      async saveQaResults(report, token = this.capture(), id = token.view.selectedId) {
        const response = await this.invoke(this.path(`/api/batch/run/${encodeURIComponent(id)}`, {}, token), "GET", undefined, token);
        const latest = response.run || response;
        if (editingLocked(latest)) throw new Error("当前翻译或 QA 尚未结束，报告已保留，请稍后重试");
        let changed = false;
        const segments = latest.segments.map((segment) => {
          const checked = (report.segments || []).find((item) => item.source === segment.source && item.translation === segment.translation);
          if (!checked) return segment;
          changed = true;
          const score = Number.isFinite(checked.scores?.overall) ? checked.scores.overall : null, failed = Boolean(checked.fallbackReason);
          return { ...segment, result: { ...segment.result, qa: null, issues: checked.issues || [], qaScore: score,
            aiQa: { used: score !== null && !failed, status: failed ? "failed" : score !== null ? "completed" : "not_run", score, fallbackReason: checked.fallbackReason || "" } } };
        });
        if (changed) await this.invoke("/api/batch/run", "POST", this.body({ batchId: id, segments }, token), token);
        await this.loadRun(token, id);
      }
      edit(id, value) {
        if (editingLocked(this.view.run)) return false;
        const run = this.view.run, original = run.segments.find((segment) => segment.id === id);
        if (!original) return false;
        const drafts = this.view.drafts[run.batchId] ||= {};
        if (value === (original.translation || "")) delete drafts[id]; else drafts[id] = value;
        delete this.view.exports[run.batchId]; delete this.view.sections[`qa:${run.batchId}`];
        this.view.manual = true; this.emit(); return true;
      }
      async saveDrafts(token) {
        const id = token.view.selectedId, drafts = { ...token.view.drafts[id] };
        if (!Object.keys(drafts).length) return;
        if (editingLocked(token.view.run)) throw new Error("当前翻译或 QA 尚未结束，草稿已保留，请稍后保存");
        const response = await this.invoke(this.path(`/api/batch/run/${encodeURIComponent(id)}`, {}, token), "GET", undefined, token);
        const latest = response.run || response;
        if (editingLocked(latest)) throw new Error("当前翻译或 QA 尚未结束，草稿已保留，请稍后保存");
        const segments = latest.segments.map((segment) => !Object.hasOwn(drafts, segment.id) ? segment : { ...segment, translation: drafts[segment.id], status: drafts[segment.id].trim() ? "done" : "pending", error: "", accepted: false,
          result: { ...segment.result, translation: drafts[segment.id], qaScore: null, issues: [], qa: null, aiQa: { status: "not_run", used: false, score: null } } });
        await this.invoke("/api/batch/run", "POST", this.body({ batchId: id, segments,
          ...(latest.runnerOptions?.reviewFinal ? { runnerOptions: { reviewFinal: { ...latest.runnerOptions.reviewFinal, complete: false, stale: true } } } : {}) }, token), token);
        for (const [segmentId, value] of Object.entries(drafts)) if (token.view.drafts[id]?.[segmentId] === value) delete token.view.drafts[id][segmentId];
        await this.loadRun(token, id);
      }
      save() { return this.perform("save", async (token) => { await this.saveDrafts(token); return "译文已保存，可导出到 memoQ 审校。"; }); }
      retry(verb, segmentIds, failedOnly) {
        const id = this.view.selectedId;
        return this.perform(`${verb}:${id}`, async (token) => {
          if (this.dirty(id)) throw new Error("请先保存当前译文修改，再重试");
          if (editingLocked(token.view.run) || token.view.run.contextBriefPending) throw new Error("当前任务仍在执行，请结束后重试");
          const args = segmentIds === undefined ? {} : { segmentIds };
          if (typeof failedOnly === "boolean") {
            args.failedOnly = failedOnly;
            token.view.operations[`${verb}:${id}`].failedOnly = failedOnly;
          }
          const result = await this.invoke(`/api/batch/run/${encodeURIComponent(id)}/${verb}`, "POST", this.body(args, token), token);
          delete token.view.exports[id]; delete token.view.sections[`qa:${id}`];
          await this.loadRun(token, id);
          return result.message || (result.count === 0 ? "没有需要重试的句段" : "重试已提交，可在任务概览查看进度。");
        });
      }
      linkReviewedFinal({ path, libraryId }) {
        const id = this.view.selectedId;
        return this.perform(`final:${id}`, async (token) => {
          if (this.dirty(id)) throw new Error("请先保存或放弃当前译文草稿，再关联人工终稿");
          const result = await this.request({ action: "review-final", batchId: id, projectId: token.view.projectId, path, libraryId }, token);
          token.view.sections[`final:${id}`] = result;
          delete token.view.sections[`qa:${id}`];
          await this.loadRun(token, id); await this.refresh();
          if (excludedReviewRows(result)) return "部分终稿待修正";
          return result.alreadyLinked ? "当前终稿版本已关联" : result.failures?.length ? "终稿关联有未完成项目，请查看报告" : "已关联人工终稿，TM 与学习证据已更新";
        });
      }
      ask(text, key = "agent-read") {
        return this.perform(key, async (token) => {
          if (!this.prompt) throw new Error("当前会话的 Agent 入口不可用");
          await this.prompt(this.sessionId, text, token.view.workspace);
          return "已交给当前会话的 Agent";
        });
      }
      compileResource(resource) {
        return this.compileResources([{ path: resource.path, purpose: resource.purpose, ...(resource.libraryId ? { libraryId: resource.libraryId } : {}) }], `agent-compile:${resource.purpose}:${resource.path}`);
      }
      compileResources(selection, key = "compile-all-resources") {
        return this.perform(key, async (token) => {
          if (selection?.length === 0) throw new Error("请先选择资源文件");
          // 用户约定：进入主 TM 库的文件就是人工审校稿，编译即导入主 TM 并接回学习轨迹。
          // 编译请求先发出（不等待），导入并行执行，最后合并结果。
          const planPromise = this.request({ action: "workspace", actionType: "compilations", localFirst: true, ...(selection === undefined ? {} : { selection }) }, token);
          const mainTmNote = await this.importMainTmForCompile(selection, token);
          const plan = await planPromise;
          const groups = (plan.groups || []).map((group) => ({ ...group, files: group.files.filter((file) => file.status === "pending") })).filter((group) => group.files.length);
          const queued = groups.reduce((sum, group) => sum + group.files.length, 0);
          const ready = (plan.groups || []).flatMap((group) => group.files).filter((file) => file.status === "ready");
          const local = ready.filter((file) => file.compiledNow).length, skipped = ready.length - local;
          if (local) {
            await this.refresh();
            if (!this.valid(token)) return;
          }
          token.view.operations[key].compilation = { queued, skipped, local, failures: plan.failures || [] }; this.emit();
          if (!queued && plan.failures?.length) throw new Error(plan.failures.map(item => `${item.path}：${item.error}`).join("\n"));
          if (!queued && local) return ["已完成本地编译", mainTmNote].filter(Boolean).join("；");
          if (!queued) return [skipped ? "所选资源均已编译，无需重复" : "没有可提交的编译资源", mainTmNote].filter(Boolean).join("；");
          if (!this.prompt) throw new Error("当前会话的 Agent 入口不可用");
          await this.prompt(this.sessionId, `请按每个库处理以下增量编译任务 ${JSON.stringify(groups)}。只编译列出的文件，保留未选中文件的已有编译内容。先使用 DSH 原生工具理解原文件的内容和排版，不要求用户调整原件或套用固定模板；再用脚本按识别结果全量提取，不得仅用样本代替全文。每个库只写一个更新 JSON 到该组 updatePath，格式为 {resources:[{path,hash,terms:[{ja,zh,note}]}]}；TM 的每个来源用 entries:[{source,target,context,file}]。风格指南用 {path,hash,format:"kami-guide-v1",complete:true,style_guide:"完整 Markdown 正文"}，按原顺序保留全部标题、规则、适用条件、例外、正反例和表格关系。逐页核对，记录承载规则的字体、颜色、删除线与图示信息；无法完整表达时报告待编译，不要提交摘要或标记完成。术语保留备注，TM 保留上下文和来源。排除表头、空行、memoQ 保护行，不改写原件。同原文的不同译法保留，不只按原文覆盖。然后以该组第一个来源 path、purpose、libraryId 调用 kami_file_import，传 compiledPath:updatePath；Host 会增量合并、去重到该库唯一的编译文件，保留未选中内容。不要给每个来源另建编译文件，也不要重新提交未变化的来源。只有 compilation.status=ready 才报告完成，并汇报各库条数、重复合并和读取失败结果。`, token.view.workspace);
          return ["已交给当前会话的 Agent", mainTmNote].filter(Boolean).join("；");
        });
      }
      /** 编译主 TM 库的审校稿时自动导入主 TM：写入人工确认条目并匹配学习轨迹。 */
      async importMainTmForCompile(selection, token) {
        const libraries = this.workspace?.libraries || [];
        const masterIds = new Set(libraries.filter((item) => item.kind === "translation_memory" && item.role === "master" && item.enabled !== false).map((item) => item.id));
        if (!masterIds.size) return "";
        const paths = new Set();
        if (selection === undefined) {
          for (const id of masterIds) for (const path of linkedPaths(this.workspace?.config || {}, "tm", id)) paths.add(path);
        } else {
          for (const item of selection || []) if (item?.purpose === "tm" && masterIds.has(item.libraryId) && item.path) paths.add(item.path);
        }
        const reviewPaths = [...paths].filter((path) => /.(mqxliff|xliff)$/iu.test(path));
        if (!reviewPaths.length) return "";
        try {
          const report = await this.request({ action: "review-tm-import", projectId: token.view.projectId, libraryId: [...masterIds][0], paths: reviewPaths, dryRun: false, assumeConfirmed: true }, token);
          await this.refresh();
          if (!this.valid(token)) return "";
          return `主 TM 导入：写入 ${report.written || 0} 条；学习轨迹新增 ${report.linked || 0} 条、更新 ${report.updated || 0} 条${report.ambiguous ? `；歧义 ${report.ambiguous} 条` : ""}${report.unmatched ? `；未匹配 ${report.unmatched} 条` : ""}`;
        } catch (error) {
          return `主 TM 导入失败：${error.message}`;
        }
      }
      loadSection(name, operation) {
        return this.perform(`section:${name}`, async (token) => {
          const current = token.view.operations[`section:${name}`];
          const value = await operation(token);
          if (this.valid(token) && current === token.view.operations[`section:${name}`]) token.view.sections[name] = value;
        }, true);
      }
    }
    return { WorkbenchModel, resourceFields, linkedPaths, resourceSelection, libraryPriorityChanges, chooseBatch, batchLabel, skillLabel, skillStrategyText, excludedReviewRows, finalReviewStatus, editingLocked, qaLabel, qaSummary, proofreadRetryable, qaRetryStage, qaRetryable, issuesOf, reportScore, reviewPage, resourcePage, promotionReady, segmentFailed };
  }
});

window.__ModuleLoader__.load({
  id: "kami-dsh",
  factory(require) {
    const React = require("react");
    const h = React.createElement;
    const { useState, useEffect, useRef } = React;
    const WORKBENCH_KIND = "kami-workbench";
    const WORKBENCH_TYPE = "kami-dsh/workbench";
    const words = {
      "Kami 翻译工作台": "Kami Workbench", "打开 Kami 翻译工作台": "Open Kami Workbench", "日语 → 简体中文 · 本地资产与任务": "Japanese → Simplified Chinese · Local assets and jobs",
      "翻译": "Translate", "资产": "Assets", "审校": "Review", "参考资料": "References", "学习": "Learning", "任务": "Jobs", "设置": "Settings",
      "新项目名称": "New project name", "新建项目": "New project", "请选择项目": "Select a project", "关联会话": "Session", "刷新": "Refresh",
      "先建立翻译会话": "Start a translation session first", "填写工作目录并新建翻译会话，或选择已有会话。": "Create a translation session with a working directory, or select an existing session.",
      "导入待译文件": "Import a file", "粘贴日语原文": "Paste Japanese source", "创建批次": "Create batch", "文件队列": "Files", "暂无文件": "No files yet",
      "开始 / 续跑": "Start / resume", "暂停": "Pause", "导出文件": "Export", "保存修改": "Save edits", "原文": "Source", "译文": "Translation",
      "段": "segments", "术语": "Terms", "翻译记忆": "Translation memory", "搜索": "Search", "上一页": "Previous", "下一页": "Next", "已显示": "Showing", "共": "of",
      "导入双语资产": "Import bilingual assets", "确认入库": "Approve import", "条候选": "candidates", "暂无条目": "No entries", "状态": "Status",
      "运行 QA": "Run QA", "质量报告": "Quality report", "尚未运行": "Not run yet", "上传参考资料": "Upload reference", "生成候选策略": "Propose strategy",
      "风格规范": "Style profiles", "风格指南": "Style guides", "人工风格指南": "Human style guides", "选择风格指南": "Select a style guide", "导入并立即启用": "Import and enable", "已启用": "Enabled", "当前生效": "Active", "历史版本": "Previous version", "指南全文": "Full guide", "尚未上传风格指南": "No style guides uploaded yet",
      "支持 .txt、.md、.docx；最大 5 MB，正文最多 50,000 字。": "Supports .txt, .md and .docx; up to 5 MB and 50,000 characters.", "仅用于当前项目；启用新指南后，旧版保留在历史记录中。": "Applies to this project only. Enabling a new guide keeps the previous version in history.",
      "策略版本": "Strategies", "评测": "Evaluate", "激活": "Activate", "备份本地数据库": "Back up database", "保存设置": "Save settings",
      "准备中…": "Working…", "已完成": "Done", "已保存": "Saved", "已提交": "Submitted", "请选择项目后继续": "Select a project to continue", "本地存储": "Local storage",
      "文件": "File", "关闭": "Close", "将保存当前译文为人工批准的 TM，并写入学习证据。": "Save this translation as human-approved TM and learning evidence.", "处理": "Process", "总分": "Score"
    };
    const zh = Object.fromEntries(Object.keys(words).map((key) => [key, key]));
    const { WorkbenchModel, resourceFields, linkedPaths, resourceSelection, libraryPriorityChanges, batchLabel, skillLabel, skillStrategyText, excludedReviewRows, finalReviewStatus, editingLocked, qaLabel, qaSummary, proofreadRetryable, qaRetryStage, qaRetryable, issuesOf, reportScore, reviewPage, resourcePage, promotionReady, segmentFailed } = require("kami-dsh/client.workbench-state.js");
    Object.assign(words, { "任务等待手动处理": "Action needed", "待处理任务": "Tasks needing action", "段待处理": "segments need attention", "项待处理": "items need attention", "重试校对": "Retry proofreading", "查看待处理任务": "Open task", "重试失败译段": "Retry failed segments", "重新运行一致性检查": "Rerun consistency review", "重新运行术语普查": "Rerun term survey" });
    Object.assign(words, {
      "设置分类": "Settings categories", "常规与备份": "General and backup", "QA 规则": "QA rules", "质量参数": "Quality parameters", "本地 QA 规则": "Local QA rules", "当前项目": "Current project", "始终启用": "Always enabled", "阻断": "Blocking", "警告": "Warning", "提示": "Info", "保存参数": "Save parameters", "保存 QA 规则": "Save QA rules", "已保存 QA 规则": "QA rules saved", "的严重度": " severity",
      "管理本地参数与当前项目的 QA 规则。": "Manage local parameters and QA rules for the current project.", "配置工作区输出目录，或备份本地数据库。": "Set the workspace output directory or back up the local database.", "保存后用于当前项目的后续 QA 检查；文件和标签结构规则始终启用。": "Saved rules apply to subsequent QA checks in this project. File and tag structure checks are always enabled.", "参数修改会一并保存；切换标签页保留未保存内容。": "Parameter edits are saved together. Switching tabs keeps unsaved changes.", "只保存当前项目的 QA 规则。": "Save QA rules for this project only.", "保存当前本地数据库的完整副本。": "Save a complete copy of the local database.",
      "待编译，可交给 Agent": "Agent review available", "已在本地编译": "Compiled locally", "已完成本地编译": "Local compilation complete", "让 Agent 编译选中项": "Ask agent to compile selected", "让 Agent 编译全部待处理项": "Ask agent to compile all pending", "关联后先在本地编译。需要核对的文件会显示原因，可手动交给 Agent。": "Files compile locally when linked. Review the reason for any pending file and choose whether to ask the agent.", "待编译，本批未使用": "Pending compilation; excluded from this batch", "已编译，可用于翻译": "Compiled and ready for translation", "让 Agent 编译": "Ask agent to compile", "刷新编译状态": "Refresh compilation status",
      "编译全部待编译": "Compile all pending resources", "编译选中": "Compile selected", "全选筛选结果": "Select all filtered files", "清空选择": "Clear selection", "已选择": "Selected", "已提交编译": "Submitted for compilation", "未变化，跳过": "Unchanged, skipped", "所选资源均已编译，无需重复": "Selected resources are already compiled", "没有可提交的编译资源": "No resources can be submitted", "只编译新增或变化的文件，按库合并并去重。": "Compile new or changed files and merge deduplicated results by library.", "同库文件共用一份编译结果，选中更新会保留其他文件内容。": "Files in one library share one compiled result. Updating selected files preserves the others.",
      "选择": "Select",
      "已完成编译": "Compiled", "待编译": "Awaiting compilation", "有文件待编译": "Files awaiting compilation", "状态检查失败": "Status check failed", "检查中…": "Checking…",
      "参考资料只关联原件，翻译时由 Agent 按需直接查阅，不预解析或编译。": "References link to originals only. The agent reads them as needed during translation, without preprocessing or compilation.",
      "原文、术语、TM 和风格指南沿用此版本；参考资料按需读取当前原件。": "Source text, terms, TM and style guides keep this version. References are read from current originals as needed.",
      "项目资产": "Project assets", "按库关联本地原文件，统一管理任务所用的术语、记忆、指南和资料。": "Link local originals by library to manage terms, memories, guides and references.", "关联本地文件": "Link local files", "关联文件": "Linked files", "已有条目": "Saved entries", "个关联文件": "linked files", "新增库并关联文件": "Create a library and link files", "上移": "Move up", "下移": "Move down", "提高优先级": "Raise priority", "降低优先级": "Lower priority", "已调整库优先级": "Library priority updated", "库内关联原文件，由 Agent 查阅；优先级数字越小越优先，使用 ↑ ↓ 调整。": "Link originals for the Agent to read. Lower numbers have higher priority; use ↑ ↓ to reorder.",
      "任务": "Tasks", "资源": "Resources", "当前工作区": "Workspace", "更换项目": "Change project", "已连接": "Connected", "连接中": "Connecting", "连接失败": "Connection failed",
      "尚未绑定项目": "No project bound", "选择已有项目": "Select an existing project", "绑定项目": "Bind project", "新建并绑定": "Create and bind", "项目绑定": "Project binding",
      "快捷建批": "New batch", "在主会话中描述任务，也可以在此指定工作区文件。": "Describe a task in the conversation, or choose a workspace file here.", "待译文件路径": "Source file path", "本批次资源": "Resources for this batch",
      "解析并创建批次": "Parse and create batch", "创建后先预览原文，再开始翻译。": "Preview the parsed source before starting translation.", "仅覆盖本批次选择，不修改工作区默认资源。": "These selections apply to this batch only.",
      "当前任务": "Current task", "选择翻译批次": "Select a batch", "暂无翻译批次": "No translation batches", "从工作区开始": "Start with your workspace", "指定原文、关联资源，然后开始第一批翻译。": "Choose a source file and resources to start your first batch.",
      "正在处理": "In progress", "已暂停": "Paused", "待开始": "Ready", "需要处理": "Needs attention", "处理中": "Working", "翻译进度": "Translation progress", "问题": "issues", "失败": "failed", "未译": "pending",
      "翻译": "Translation", "质量检查": "QA", "一致性": "Consistency", "术语普查": "Term survey", "未开始": "Not started", "等待中": "Waiting", "已关闭": "Disabled", "等待条件": "Blocked",
      "逐段 QA": "Segment QA", "查看逐段 QA详情": "View segment QA details", "按各段使用的流程统计": "Counted by each segment’s workflow", "旧版校对后 QA": "Legacy post-proofreading QA", "重试此句模型 QA": "Retry model QA for this segment",
      "初稿 QA": "Draft QA", "筛出明确问题，交给校对": "Flag concrete issues for proofreading", "结合初稿提示校对并保存译文": "Proofread with draft findings and save", "手动检查此句 QA": "Run QA on this segment", "校对完成 · 可手动 QA": "Proofread · QA available", "校对稿可按需手动检查": "Run QA on the proofread text when needed",
      "开始翻译": "Start translation", "继续翻译": "Resume translation", "等待当前阶段结束": "Wait for the current stage", "批次需要先完成语境分析，请在主会话中推进。": "Complete the context brief in the conversation before starting this batch.",
      "已冻结的任务资源": "Frozen task resources", "任务启动后保持此版本；资源页预览的是工作区最新版。": "This task keeps its snapshot. Resource previews show the current workspace file.", "旧版任务 · 沿用原有资源": "Legacy task · original resources", "创建时间": "Created", "原文文件": "Source file",
      "译文复核": "Review translations", "全部译段": "All segments", "仅看问题": "Issues only", "尚未翻译": "Untranslated", "定位问题译段": "Find an issue", "此筛选下没有译段": "No matching segments", "待重新检查": "QA needs rerun",
      "尚未执行 QA": "QA not run", "规则检查": "Rule checks", "QA 未完成": "QA incomplete", "模型 QA": "Model QA", "执行中只读；阶段结束后可编辑译文。": "Read-only while processing. Edit once the stage settles.",
      "有未保存的译文草稿": "Unsaved translation drafts", "切换批次前，保存或放弃当前草稿。": "Save or discard your drafts before switching batches.", "保存并切换": "Save and switch", "放弃并切换": "Discard and switch", "取消切换": "Cancel", "草稿保存在当前会话中，退出应用前请保存。": "Drafts stay in this session. Save before exiting the app.",
      "译文已保存，可导出到 memoQ 审校。": "Translation saved. Export it for review in memoQ.",
      "检查本批次": "Check this batch", "查看上次报告": "View saved report", "上次保存的质量报告": "Last saved QA report", "当前任务快照": "Current task snapshot", "当前工作区最新资源": "Latest workspace resources", "报告没有评分": "No score available", "重试": "Retry",
      "只补失败分片时会保留其他分片的分析结果。": "Retrying failed chunks keeps the other analysis results.", "让 Agent 排查导出错误": "Ask Agent to diagnose export", "旧报告未记录失败位置，无法单独重试。": "This older report has no locations for an isolated retry.", "旧报告未记录可安全重试的术语修订。": "This older report lacks the details needed to retry term repairs.", "导出前需修复": "Repair before export", "让 Agent 修复": "Ask Agent to repair", "重新核对": "Check again", "仅重试失败分片": "Retry failed chunks only", "重新分析全部语境": "Reanalyze all context", "仅重试一致性失败项": "Retry failed consistency items only", "重新检查全部一致性": "Recheck all consistency", "仅重试术语失败项": "Retry failed survey items only", "重新普查全部术语": "Rerun full term survey",
      "工作区导出": "Export to workspace", "导出路径": "Output path", "留空使用工作区默认输出目录；同名文件会提示覆盖或改名。": "Leave blank for the workspace output directory. Existing files prompt for overwrite or a new name.", "同名文件已存在": "File already exists", "可以覆盖该文件、自动改名另存，或修改上面的导出路径后重试。": "Overwrite it, save under a new name, or change the output path above and retry.", "这个文件是原件或工作区配置，不能覆盖。": "This file is an original or workspace configuration and cannot be overwritten.", "确认覆盖": "Confirm overwrite", "覆盖": "Overwrite", "自动改名另存": "Save under a new name", "取消": "Cancel", "导出成功": "Exported", "任务记录": "Task history", "后台任务": "Background task", "独立审校": "Standalone QA", "翻译批次": "Translation batch", "打开批次": "Open batch", "关联批次": "Related batch", "任务 ID": "Task ID", "暂无任务记录": "No task history",
      "下次任务使用的资源": "Resources for the next task", "这些路径引用工作区原件；新建批次时读取最新版。": "These paths reference workspace originals. New batches read the latest content.", "工作区相对路径": "Workspace-relative path", "预览最新版": "Preview latest file", "关联到下次任务": "Use for the next task", "解除关联": "Unlink", "已关联": "Linked", "尚未关联文件": "No files linked", "工作区最新版预览": "Latest workspace preview", "关闭预览": "Close preview", "预览条数": "Preview items", "总条数": "Total items", "字符": "characters", "文件大小": "File size", "用途": "Purpose",
      "项目旧指南与参考资料": "Legacy project guides and references", "查看旧版资源": "View legacy resources", "旧版项目指南": "Legacy project guide", "正式资产库": "Canonical assets", "工作区文件资源请在“资源”中关联，不会自动写入正式库。": "Link workspace files in Resources. They are not automatically imported into the canonical library.",
      "搜索资产": "Search assets", "暂无正式资产": "No canonical assets", "工作区输出目录": "Workspace output directory", "保存输出目录": "Save output directory", "输入相对目录，例如 outputs": "Enter a relative directory, e.g. outputs", "本地参数与备份": "Local settings and backup", "已保存输出目录": "Output directory saved",
      "学习与评测": "Learning and evaluation", "人工激活后才用于后续任务。": "Activation requires your confirmation before use in future tasks.", "指南全文": "Full guide", "运行中": "Running", "已取消": "Cancelled", "已失败": "Failed", "已提交评测": "Evaluation submitted", "已激活": "Activated", "已关联工作区文件": "Workspace file linked", "已解除关联，工作区原件保留": "Unlinked. The original file is preserved.",
      "自动学习状态": "Automatic learning status", "自动学习": "Automatic learning", "等待样本": "Waiting for samples", "准备候选": "Preparing candidate", "自动评测中": "Evaluating", "自动门禁中": "Running gate", "需要处理": "Needs attention", "等待确认启用": "Ready for activation", "失败样本已自动重试": "Failed samples retried", "查看候选进度": "View candidate progress",
      "请明确选择已有 Kami 项目，或创建一个新项目。": "Select an existing Kami project or create a new one.", "未保存译文不会用于检查或导出。": "Save your drafts before QA or export.", "暂无待处理问题": "No pending issues", "资源已冻结": "Resources frozen", "返回任务": "Back to task",
      "发现新批次": "New batches found", "查看新批次": "View new batch", "复核译文": "Review translations", "重试未完成 QA": "Retry incomplete QA", "暂无已记录问题": "No recorded issues", "检查未完成，不表示通过": "Checks are incomplete. This is not a pass."
    });
    Object.assign(words, { "方向": "Direction", "快筛": "Screening", "个方向通过": "directions passed", "失败案例修复": "Failure cases improved", "适用范围": "Applicability", "语体": "Content type", "领域": "Domain", "用途": "Usage", "仅作参考，可结合句义灵活采用": "For reference only; apply flexibly with context" });
    Object.assign(words, { "删除候选": "Delete candidate", "候选已删除": "Candidate deleted", "删除后不可恢复。": "This cannot be undone。" });
    Object.assign(words, { "已开始生成候选（多方向 + 快筛）": "Generating candidates (multi-direction + screening)" });
    Object.assign(words, { "导入审校终稿": "Import reviewed final", "个审校文件": "reviewed files", "审校终稿导入": "Reviewed final import", "预演": "Preview", "已导入": "Imported", "按 memoQ 条目 ID 优先匹配学习轨迹；文件拆分或文件名不同不影响。": "Matches learning trajectories by memoQ entry ID first; split files and different filenames are fine.", "已确认条目": "confirmed entries", "可自动匹配": "auto-matched", "歧义待确认": "ambiguous", "未匹配": "unmatched", "跳过未审校": "skipped unconfirmed", "按 context ID 匹配": "matched by context ID", "按原文唯一匹配": "matched by unique source", "已人工采纳且译文相同": "already accepted with same target", "确认导入": "Confirm import", "取消": "Cancel", "主 TM 已写入": "Written to master TM", "学习轨迹新增": "learning trajectories linked", "更新": "updated", "未变化": "unchanged", "失败": "Failed", "可到学习中心生成候选。": "Go to the learning center to generate a candidate.", "关闭": "Close", "歧义/未匹配示例": "Ambiguous/unmatched examples" });
    Object.assign(words, {"当前项目": "Current project", "选择候选": "Select candidate", "评测结果已保存": "Evaluation result saved", "交给 Agent 审校": "Ask agent to review", "返回译段列表": "Back to segments", "页": "Page", "跳转页码": "Go to page", "搜索原文、译文或段号": "Search source, translation or number", "搜索译段": "Search segments", "译段筛选": "Segment filter", "上个问题": "Previous issue", "下个问题": "Next issue", "译段列表": "Segments", "未保存": "Unsaved", "当前任务分区": "Task sections", "任务概览": "Overview", "工作区资源": "Workspace resources", "关联原文件，Agent 按任务需要查阅；新批次使用最新版本。": "Link original files. The agent reads them as needed; new batches use their latest versions.", "关联工作区文件": "Link a workspace file", "关联文件": "Link file", "个文件": "files", "搜索文件名或路径": "Search file names or paths", "搜索资源文件": "Search resource files", "全部文件": "All files", "上一级": "Parent folder", "让 Agent 查看原文件": "Ask agent to read original", "文件版本": "File version", "项目资产库": "Project libraries", "术语按库管理；TM 按库、来源文件和条目逐层浏览。": "Browse terms by library and TM by library, source file and entry.", "术语库": "Term bases", "记忆库 TM": "Translation memory", "个库": "libraries", "条": "entries", "全部库（合并视图）": "All libraries (merged)", "打开": "Open", "启用": "Enable", "主 TM": "Master TM", "工作 TM": "Working TM", "参考 TM": "Reference TM", "优先级": "Priority", "新增库": "New library", "库名称": "Library name", "库用途": "Library role", "创建库": "Create library", "全部库": "All libraries", "未标注来源": "Unspecified source", "搜索来源文件": "Search source files", "查看条目": "View entries", "条人工终稿": "human final translations", "人工确认": "Human approved", "机器译文": "Machine translation", "已批准": "Approved", "草稿": "Draft", "此库暂无来源文件": "No source files in this library", "翻译进度": "Translation progress", "启用的术语库参与翻译检索。": "Enabled term bases participate in translation retrieval.", "主 TM 保存人工确认译文，工作 TM 保存机器译文，参考 TM 提供检索参考。": "Master TM stores human-approved translations, working TM stores machine translations, and reference TM supports retrieval.", "学习中心": "Learning center", "按当前项目积累人工终稿；候选通过评测和门禁后，由你启用。": "Learn from human final translations in this project. Activate a candidate after evaluation and gate checks.", "学习流程": "Learning workflow", "生效版本": "Active version", "候选": "Candidate", "门禁": "Gate", "暂无记录": "No record", "尚未评测": "Not evaluated", "可以启用": "Ready to activate", "等待检查": "Waiting for checks", "当前生效版本": "Active version", "策略内容": "Strategy", "使用当前版本的默认策略": "Uses the version's default strategy", "查看候选": "View candidates", "候选版本": "Candidate versions", "选择并评测": "Select for evaluation", "变更内容": "Changes", "暂无候选": "No candidates", "从人工确认的终稿生成候选，不会自动替换生效版本。": "Generate a candidate from human-approved final translations. It does not replace the active version automatically.", "受测候选": "Candidate under test", "先生成候选": "Generate a candidate first", "生效版本与候选评测": "Compare active version and candidate", "使用未参与候选学习的人工终稿做配对评测。": "Evaluate paired outputs on human final translations excluded from candidate training.", "开始评测": "Start evaluation", "个配对样本": "paired samples", "指标": "Metric", "QA 分数": "QA score", "硬错误": "Hard errors", "术语准确率": "Term accuracy", "查看门禁": "View gate", "固定 Gold Set 与失败回归": "Fixed Gold Set and regression cases", "启用 Gold 样本": "Active Gold samples", "启用回归案例": "Active regression cases", "运行门禁": "Run gate", "管理固定质量资产": "Manage fixed quality assets", "从人工终稿预览 Gold Set": "Preview Gold Set from human finals", "个样本": "samples", "确认建立并启用": "Create and enable", "按最新证据重建回归集": "Rebuild regression suite", "启用候选": "Activate candidate", "当前候选评测和门禁已通过，可由你确认启用。": "This candidate has passed evaluation and current gate checks. You can activate it.", "需要当前候选的配对评测通过，且门禁结论覆盖最新质量资产。": "The candidate must pass paired evaluation and gate checks covering the current quality assets.", "确认启用候选": "Confirm activation", "确认启用": "Confirm activation", "规范内容": "Style instructions", "来源证据与变更原因": "Evidence and reasons for changes", "搜索原文、译文或来源": "Search source, translation or origin", "搜索学习证据": "Search learning evidence", "评测通过": "Evaluation passed", "需要复核": "Needs review", "未通过": "Failed", "已通过": "Passed", "已阻断": "Blocked", "证据不足": "Insufficient evidence", "评测无效": "Evaluation invalid", "配对统计": "Paired statistics", "组配对": "paired cases", "统计判定": "Statistical verdict", "建议晋升": "Promote recommended", "配对统计判定回退": "Paired statistics show a regression", "无法下结论（证据不足或噪声）": "Inconclusive (insufficient evidence or noise)", "评测无效（语料体不匹配）": "Evaluation invalid (sample scope mismatch)", "交给 Agent 建批": "Ask agent to prepare batch", "直接解析建批": "Parse batch directly", "已交给当前会话的 Agent": "Sent to this session's agent", "已创建资源库": "Library created", "后台任务已提交，可在任务记录中查看进度。": "Background task submitted. Check task history for progress."});
    Object.assign(words, {
      "检查译文": "Check translation", "译文检查": "Translation checks", "终稿与学习": "Reviewed final", "待 memoQ 审校": "Awaiting memoQ review", "memoQ 人工终稿": "Human final from memoQ",
      "已关联人工终稿": "Reviewed final linked", "关联人工终稿": "Link reviewed final", "人工终稿相对路径": "Reviewed file path", "终稿记忆库": "Final translation memory", "终稿关联报告": "Final file report", "更换或重新关联终稿": "Link an updated final",
      "人工审校在 memoQ 完成，之后关联本地终稿。": "Review in memoQ, then link the local final file.",
      "导入 memoQ 并完成人工审校后，将双语终稿放回工作区，再关联到本批次。": "Review the export in memoQ, place the bilingual final in the workspace and link it to this batch.",
      "在 memoQ 完成人工审校后，关联本地双语终稿。整份终稿用于 TM，本批对应译段用于学习差异和术语更新。": "Link the local bilingual final after review in memoQ. The whole file supplies TM; matching batch segments supply learning and term updates.",
      "请先保存或放弃当前译文草稿，再关联人工终稿": "Save or discard translation drafts before linking the final.", "当前终稿版本已关联": "This final version is already linked", "终稿关联有未完成项目，请查看报告": "Some updates are incomplete. Check the report.", "已关联人工终稿，TM 与学习证据已更新": "Final linked. TM and learning evidence updated.",
      "TM 条目": "TM entries", "学习轨迹": "Learning samples", "术语更新": "Term updates", "待核对术语": "Terms to check", "对齐原批次": "Matched segments", "修改": "Changed", "条已审校轨迹": "reviewed learning samples",
      "已记录的人工终稿可在学习中心生成项目风格候选。": "Use the linked final evidence to generate project style candidates in Learning.", "未采用的终稿条目": "Excluded final entries",
      "部分终稿待修正": "Some final entries need correction", "请核对未采用条目的原文和条目 ID，保存修正后的终稿，再点“关联人工终稿”。": "Check the source and entry IDs of the excluded entries, save the corrected file, then link it again.",
      "每个样本 {n} 轮": "{n} rounds per sample",
      "已有译法冲突或证据不足的条目集中保留，核对后再更新术语库。": "Conflicting terms and uncertain evidence are collected here for checking before updating the term base.",
      "人工终稿使用 MQXLIFF / XLIFF": "Use MQXLIFF / XLIFF for reviewed finals", "从 memoQ 导出双语原文件建批，可用条目身份准确接回人工终稿。": "Create the batch from a bilingual memoQ export so segment identities can align the reviewed final."
    });
    Object.assign(words, {
      "翻译任务": "Translation tasks", "从全文语境到逐段润色，再完成整批检查与交付。": "Understand the document, polish each segment, then check and deliver the batch.",
      "通读全文，识别内容分区与跨段关联": "Read the document to identify sections and connections", "带入全文语境": "Apply document context", "可选": "Optional", "短文件可按需分析，帮助理解全文。": "Analyze short files when document context is useful.",
      "旧版记录": "Legacy record", "部分完成": "Partially completed", "段旧版译文未记录此阶段": "legacy segments have no record of this stage",
      "资源编译": "Resource compilation", "资产分类": "Asset categories", "结合当前工作区最新资源，核对原文与译文。": "Check source and translation against the current workspace resources.",
      "将本批次译文写回文件，保存到工作区。": "Write this batch's translations to a file in the workspace.",
      "输出目录与数据备份": "Output and backups", "规则开关与严重度": "Rules and severity", "模型选择与输出预算": "Model and output budget", "评分与质量阈值": "Quality thresholds", "原件查阅与工具轮数": "Original files and tool rounds", "样本积累与评测": "Samples and evaluation", "资源匹配与检索": "Resource retrieval", "文字与标点规范": "Text and punctuation", "任务执行参数": "Execution parameters", "分组翻译": "Translation groups", "初译与校对的分组上限": "Translation and proofreading group limits",
      "Kami 任务模型": "Kami task model", "用于翻译、语境分析、QA 和学习评测等 Kami 任务。默认跟随 DSH 会话模型；单独指定后不影响 DSH 对话与 Agent。": "Used by Kami translation, context analysis, QA, and learning. Follows the DSH session model by default; a separate choice does not affect DSH chat or the Agent.", "Kami 任务模型来源": "Kami task model source", "跟随 DSH 会话模型": "Follow the DSH session model", "单独指定模型": "Use a separate model", "Kami 提供商": "Kami provider", "Kami 模型": "Kami model", "Kami 思考强度": "Kami reasoning effort", "保存 Kami 模型": "Save Kami model", "Kami 任务模型已保存": "Kami task model saved", "Kami 任务模型改为跟随 DSH 会话模型": "Kami tasks now follow the DSH session model", "当前 Kami 任务模型": "Current Kami task model", "当前 Kami 任务模型：跟随 DSH 会话模型": "Current Kami task model: following the DSH session model", "DSH 会话模型": "DSH session model", "DSH 会话模型（对话与 Agent）": "DSH session model (chat and Agent)", "刷新模型信息": "Refresh model info", "应用模型与思考强度": "Apply model and reasoning effort",
    });
    Object.assign(words, { "正在修订候选": "Revising candidate", "修订轮次": "Revision round", "继续修订一版": "Revise once more", "重试失败样本": "Retry failed samples" });
    Object.assign(words, {
      "语境分析": "Context analysis", "查看语境分析": "View context analysis", "已覆盖": "Covered", "个分区": "sections", "文档判断": "Document assessment",
      "目标读者": "Audience", "整体语气": "Tone", "文本类型": "Text type", "内容分区": "Sections", "显示其余": "Show remaining",
      "分区备注": "Section notes", "跨段关联": "Cross-segment links", "查看相关译段": "View related segment", "查看译段": "View segment",
      "还没有语境分析": "No context analysis yet", "这批原文需要先完成语境分析才能开始翻译。": "This batch needs a context analysis before translation can start.",
      "短文件可按需分析，帮助理解全文。": "Short files can be analyzed on demand for more context.", "分析中": "Analyzing", "分析未完成": "Analysis incomplete",
      "开始语境分析": "Start context analysis", "重新分析语境": "Reanalyze context", "语境分析中": "Analyzing context",
      "仅看失败": "Failed only", "上个失败": "Previous failure", "下个失败": "Next failure", "段失败": "segments failed", "段翻译失败": "segments failed",
      "查看并重试": "View and retry", "查看失败句段": "View failed segments", "来源未记录": "Source not recorded", "条证据": "evidence items",
      "生成于": "Created", "更新于": "Updated", "基于": "Based on",
      "门禁修订": "Gate revisions", "继续门禁修订": "Continue gate revision", "回归集": "Regression suite", "回归案例": "regression cases",
      "资产同步": "Assets synced", "自动学习记录": "Automation history", "尚无启用的 Gold Set": "No active Gold Set", "上次门禁": "Last gate",
      "资产已更新，需要重跑门禁": "Assets changed; rerun the gate", "下一步": "Next step",
      "待核对": "Pending review", "需要 Kami 翻译会话": "A Kami translation session is required", "当前会话不是 Kami 翻译会话。请新建或切换到 Kami 翻译会话，再打开这个标签页。": "This session is not a Kami translation session. Create or switch to one, then open this tab.", "在右侧栏打开 Kami 翻译工作台；需要先有 Kami 翻译会话。": "Open the Kami workbench in the right sidebar; a Kami translation session is required.", "新建 Kami 翻译会话": "New Kami translation session", "当前 DSH 不支持从侧栏新建会话，请在开始页选择 Kami 翻译预设。": "This DSH version cannot create a session from the sidebar. Choose the Kami translation preset on the start page.", "处": "items", "待核对明细": "Pending items", "处待核对": "items pending review", "阶段进度": "Stage progress", "未知术语": "Unknown term", "未记录原因": "No reason recorded",
      "模型 QA 未通过或修订未生效的句子保留原译文；这里给出具体原因，可逐条查看译段。": "Sentences whose model QA failed or whose revision did not apply keep the original translation. Reasons are listed here for each item.",
      "可跨页勾选句段。翻译重试会重新翻译并自动校对；校对重试只修订现有译文，本地 QA 只检查。整批补齐后自动进入一致性检查。": "Select segments across pages. Translation retry re-translates and proofreads automatically; proofreading retry only revises existing text, and local QA only checks. A completed batch starts the consistency review automatically."
    });
    Object.assign(zh, Object.fromEntries(Object.keys(words).map((key) => [key, key])));
    const css = `
      .kami .resource-row.term-survey-row{gap:6px}.kami .term-survey-row p{margin:2px 0}.kami .term-survey-row .stack{gap:6px}
      .kami .segment-select-row{display:flex;align-items:center;gap:6px;padding-left:9px;border-bottom:1px solid var(--dsw-alias-border-l2)}.kami .segment-select-row:last-child{border-bottom:0}.kami .segment-select-row>input{flex:none}.kami .segment-select-row>.segment-row{min-width:0;border-bottom:0}
      .kami{height:100%;min-width:0;overflow:auto;container-type:inline-size;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);font:inherit;box-sizing:border-box;scrollbar-gutter:stable}
      .kami *{box-sizing:border-box}.kami button,.kami input,.kami select,.kami textarea{font:inherit;color:inherit;font-size:13px;max-width:100%}.kami button,.kami input,.kami select{border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2);min-height:32px;padding:6px 10px}.kami button{cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;line-height:1.4}.kami button:hover{background:var(--dsw-alias-interactive-bg-hover)}.kami button:disabled{opacity:.5;cursor:default}.kami button:focus-visible,.kami input:focus-visible,.kami textarea:focus-visible,.kami select:focus-visible,.kami summary:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:3px}.kami .primary{background:var(--dsw-alias-button-primary-fill);border-color:transparent;color:var(--dsw-alias-label-primary-foreground)}.kami .primary:hover{filter:brightness(.95)}.kami .quiet{border-color:transparent;background:transparent}.kami .small{font-size:12px;min-height:28px;padding:4px 7px}.kami .icon-button{width:30px;padding:5px;flex:none}.kami :not(.stack):not(.quick-form)>.button-row:not(:empty)+.button-row:not(:empty){margin-block-start:12px}.kami .button-row:empty{display:none}
      .kami :is(textarea,input:not([type]),input[type=text],input[type=search]){appearance:none;border:2px solid var(--dsw-alias-border-l2);border-radius:12px;background-clip:padding-box}
      .kami :is(textarea,input:not([type]),input[type=text],input[type=search]):focus{outline:none;border-color:var(--kami-accent,var(--dsw-alias-brand-primary));box-shadow:none}
      .kami :is(select,input[type=number]):focus{outline:none;border-color:var(--kami-accent,var(--dsw-alias-brand-primary));box-shadow:inset 0 0 0 1px var(--kami-accent,var(--dsw-alias-brand-primary))}
      @media(forced-colors:active){.kami :is(textarea,select,input:not([type]),input[type]):focus-visible{outline:2px solid Highlight;outline-offset:-2px}}
      .kami .attention-banner{display:flex;align-items:center;flex-wrap:wrap;gap:8px 14px;margin:8px 0 10px;padding:10px 14px;border:1px solid #ad8452;border-inline-start:4px solid #b97927;border-radius:9px;background:color-mix(in srgb,#c59035 12%,var(--dsw-alias-bg-layer-1));color:var(--dsw-alias-label-primary)}.kami .attention-copy{flex:1 1 165px;min-width:0}.kami .attention-copy strong{font-size:14px}.kami .attention-file{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.kami .attention-copy p{overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;margin:2px 0 0;color:var(--dsw-alias-label-secondary);font-size:12px}.kami .attention-copy select{width:100%;max-width:100%}.kami .attention-banner>.feedback{flex-basis:100%}
      .kami .button-row{display:flex;gap:10px 8px;align-items:center;flex-wrap:wrap}.kami .button-row>*{min-width:0}.kami .button-row input{flex:1;min-width:100px}.kami button svg{flex:none}.kami input,.kami select{min-width:0}.kami input[type=checkbox]{min-height:0;width:15px;height:15px;margin:0;accent-color:var(--dsw-alias-brand-primary)}
      .kami .masthead{padding:18px 20px 0;position:sticky;top:0;z-index:3;background:var(--dsw-alias-bg-layer-1)}.kami .brand-row{display:flex;align-items:center;gap:10px;min-width:0}.kami .brand-name{flex:1;min-width:0}.kami h1{margin:0;font-size:16px;font-weight:650;letter-spacing:-.3px}.kami .eyebrow{color:var(--dsw-alias-label-tertiary);font-size:10px;letter-spacing:1.5px;margin-top:3px}.kami .connection{font-size:11px;color:var(--dsw-alias-label-secondary);display:flex;align-items:center;gap:5px;white-space:nowrap}.kami .connection-dot{width:6px;height:6px;border-radius:50%;background:currentColor}.kami .workspace-bar{display:flex;align-items:center;gap:6px;padding:14px 0 13px;min-width:0;font-size:12px;color:var(--dsw-alias-label-secondary)}.kami .workspace-path{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.kami .project-chip{max-width:42%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:3px 7px;border-radius:5px;background:var(--dsw-alias-bg-layer-2);font-size:11px}.kami nav{display:flex;flex-wrap:wrap;align-items:center;gap:4px;border-bottom:1px solid var(--dsw-alias-border-l2);padding:0 0 7px}.kami nav>button{flex:0 0 auto;min-width:0;padding:6px;border:0;background:transparent;color:var(--dsw-alias-label-secondary);white-space:nowrap}.kami nav>button[aria-pressed=true]{background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);font-weight:600}.kami .body{padding:18px 20px 28px}.kami .stack{display:grid;gap:18px;min-width:0}.kami h2{font-size:18px;letter-spacing:-.4px;margin:0;font-weight:600;overflow-wrap:anywhere}.kami h3{font-size:14px;margin:0;font-weight:600}.kami p{font-size:13px;line-height:1.65;margin:7px 0;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}.kami .muted{font-size:12px;color:var(--dsw-alias-label-tertiary);line-height:1.6}.kami .section-heading{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px}.kami .section-heading h3{flex:1}.kami .card{padding:16px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;min-width:0;background:var(--dsw-alias-bg-layer-2)}.kami .inset{background:var(--dsw-alias-bg-layer-1)}.kami .rule{border-top:1px solid var(--dsw-alias-border-l2);padding-top:16px}.kami .empty{display:grid;justify-items:center;text-align:center;gap:6px;padding:28px 12px}.kami .empty p{max-width:32em}.kami label{display:grid;gap:7px;font-size:12px;color:var(--dsw-alias-label-secondary);min-width:0}.kami label>input,.kami label>select{width:100%}.kami textarea{width:100%;resize:vertical;min-height:104px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);padding:10px 12px;font-size:14px;line-height:1.75}.kami textarea[readonly]{background:var(--dsw-alias-bg-layer-2)}.kami summary{cursor:pointer;line-height:1.5;font-size:13px;color:var(--dsw-alias-label-secondary)}.kami details[open]>summary{margin-bottom:14px}.kami .feedback{font-size:12px;line-height:1.6;margin:9px 0;overflow-wrap:anywhere;display:flex;gap:8px;align-items:center;flex-wrap:wrap;color:var(--dsw-alias-label-secondary)}.kami .feedback p{margin:0;font-size:12px}.kami .error{color:var(--dsw-alias-state-error-primary)}.kami .notice{padding:10px 12px;background:var(--dsw-alias-bg-layer-3);border-radius:8px;font-size:12px;line-height:1.6}.kami .notice .button-row{margin-top:10px}.kami code{font:11px/1.65 ui-monospace,Consolas,monospace;overflow-wrap:anywhere;word-break:break-word;color:var(--dsw-alias-label-secondary)}
      .kami .task-selector{width:100%;font-size:13px}.kami .task-title{margin:5px 0 12px}.kami .task-status{display:flex;justify-content:space-between;gap:8px;align-items:center;font-size:12px;margin-bottom:10px}.kami .badge{font-size:11px;line-height:1.5;background:var(--dsw-alias-bg-layer-3);padding:2px 6px;border-radius:5px;color:var(--dsw-alias-label-secondary);white-space:nowrap}.kami .metrics{display:flex;gap:16px;flex-wrap:wrap;font-size:12px;color:var(--dsw-alias-label-secondary);margin:10px 0 16px}.kami .metrics strong{font-size:17px;color:var(--dsw-alias-label-primary);font-weight:600;margin-right:4px}.kami progress{display:block;width:100%;height:5px;accent-color:var(--dsw-alias-brand-primary);border:0}.kami .stages{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin:16px 0}.kami .stage{border-top:2px solid var(--dsw-alias-border-l2);padding-top:7px;min-width:0}.kami .stage[data-active=true]{border-color:var(--dsw-alias-brand-primary)}.kami .stage strong{font-size:11px;display:block;font-weight:500}.kami .stage span{font-size:10px;color:var(--dsw-alias-label-tertiary)}.kami .snapshot{margin-top:15px}.kami .snapshot-row{padding:8px 0;border-top:1px solid var(--dsw-alias-border-l2);display:grid;gap:2px}.kami .snapshot-row strong{font-size:12px;font-weight:500;overflow-wrap:anywhere}.kami .snapshot-row code{font-size:10px}.kami .quick-form{display:grid;gap:14px;padding-top:3px}.kami .resource-checks{display:grid;gap:9px}.kami .resource-checks label{display:flex;align-items:flex-start;gap:8px;line-height:1.5;overflow-wrap:anywhere}.kami .resource-checks input{flex:none;margin-top:2px}.kami .resource-checks fieldset{margin:0;border:0;padding:0;min-width:0;display:grid;gap:8px}.kami .resource-checks legend{font-size:11px;color:var(--dsw-alias-label-tertiary);margin-bottom:7px}.kami .quick-submit{display:flex;justify-content:space-between;gap:10px;align-items:center}.kami .quick-submit p{margin:0}
      .kami option{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2)}
      .kami .review-anchor,.kami .task-side{scroll-margin-top:160px}
      .kami .review-toolbar{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap}.kami .review-toolbar select{flex:1}.kami .issue-strip{display:flex;gap:6px;overflow:auto;padding:8px 0 4px;max-height:108px;flex-wrap:wrap}.kami .issue-strip button{font-size:11px;justify-content:flex-start;max-width:100%;text-align:left}.kami .segment{padding:16px 0;border-bottom:1px solid var(--dsw-alias-border-l2);scroll-margin-top:145px;outline-offset:3px}.kami .segment-heading{display:flex;gap:8px;justify-content:space-between;align-items:center;margin-bottom:10px;font-size:11px;color:var(--dsw-alias-label-tertiary)}.kami .pairs{display:grid;grid-template-columns:minmax(0,1fr);gap:12px}.kami .pairs>*{min-width:0}.kami .source-text{white-space:pre-wrap;line-height:1.75;font-size:14px;color:var(--dsw-alias-label-primary);padding:2px 0;margin:0}.kami .segment .source-label{display:block;font-size:11px;color:var(--dsw-alias-label-tertiary);margin-bottom:6px}.kami .issues{margin:10px 0;padding:0;list-style:none;display:grid;gap:5px}.kami .issues li{font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary);border-left:2px solid var(--dsw-alias-border-l2);padding-left:9px}.kami .segment-footer{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:9px;flex-wrap:wrap}.kami .segment-footer details{flex:1}.kami .segment-footer summary{font-size:11px}.kami .pagination{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:14px}.kami .qa-report .score{font-size:24px;font-weight:600;line-height:1.3;color:var(--dsw-alias-label-primary)}.kami .task-record{padding:11px 0;border-top:1px solid var(--dsw-alias-border-l2);min-width:0}.kami .task-record strong{display:block;font-size:12px;font-weight:500;overflow-wrap:anywhere;margin:5px 0}.kami .task-record p{font-size:12px}.kami .type-tabs{display:flex;gap:6px;flex-wrap:wrap;margin:12px 0}.kami .type-tabs button{font-size:12px}.kami .type-tabs button[aria-pressed=true]{background:var(--dsw-alias-bg-layer-3);font-weight:600}.kami .resource-row{padding:12px 0;border-bottom:1px solid var(--dsw-alias-border-l2)}.kami .resource-row strong{font-size:12px;overflow-wrap:anywhere;font-weight:500}.kami .resource-row .button-row{margin-top:7px}.kami .preview{border:1px solid var(--dsw-alias-border-l2);border-radius:10px;padding:14px;background:var(--dsw-alias-bg-layer-2)}.kami .preview-text{white-space:pre-wrap;font-size:13px;line-height:1.75;color:var(--dsw-alias-label-primary);max-height:420px;overflow:auto;padding:8px 0}.kami .asset-row{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;padding:13px 0;border-bottom:1px solid var(--dsw-alias-border-l2)}.kami .asset-row p{white-space:pre-wrap;color:var(--dsw-alias-label-primary);margin:0;font-size:13px}.kami .asset-row .badge{justify-self:start}.kami .settings-fields{display:grid;gap:14px;padding:12px 0}.kami .logs-view pre{margin:8px 0 0;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);font:11px/1.65 ui-monospace,Consolas,monospace;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;word-break:break-word;max-height:360px;overflow:auto}.kami .settings-fields label:has(input[type=checkbox]){display:flex;flex-wrap:wrap;align-items:center;gap:8px}.kami .settings-fields label:has(input[type=checkbox]) p{flex-basis:100%}.kami .binding{display:grid;gap:12px;margin-bottom:18px}
      .kami .pagination{flex-wrap:wrap;font-size:11px}.kami .page-jump{display:flex;align-items:center;gap:5px;font-size:11px}.kami .page-jump input{width:50px;min-height:28px;padding:4px}.kami .review-toolbar input{flex:1;min-width:120px}.kami .review-layout{display:grid;gap:16px;align-items:start;min-width:0}.kami .review-list{max-height:360px;overflow:auto;border:1px solid var(--dsw-alias-border-l2);border-radius:9px}.kami .segment-row{display:grid;grid-template-columns:32px minmax(0,1fr) auto;gap:9px;width:100%;border:0;border-bottom:1px solid var(--dsw-alias-border-l2);border-radius:0;text-align:left;padding:9px 10px;background:transparent;min-height:62px}.kami .segment-row:last-child{border-bottom:0}.kami .segment-row[aria-pressed=true]{background:var(--dsw-alias-bg-layer-3);box-shadow:inset 3px 0 var(--dsw-alias-brand-primary)}.kami .segment-number{font-size:10px;color:var(--dsw-alias-label-tertiary);align-self:start;padding-top:3px}.kami .segment-excerpts{min-width:0;display:grid;gap:4px;font-size:12px;line-height:1.5}.kami .segment-excerpts>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:block}.kami .segment-row .badge{font-size:10px;align-self:start}.kami .segment-editor{display:none;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;padding:14px;background:var(--dsw-alias-bg-layer-2);min-width:0}.kami .segment-editor .pairs{grid-template-columns:minmax(0,1fr)}.kami .segment-editor .source-text{max-height:180px;overflow:auto}.kami .segment-editor textarea{min-height:130px}.kami .type-tabs{padding:4px;border:1px solid var(--dsw-alias-border-l2);border-radius:9px;background:var(--dsw-alias-bg-layer-2);margin:4px 0}.kami .type-tabs button{background:transparent;border:0}.kami .breadcrumbs{display:flex;gap:6px;align-items:center;flex-wrap:wrap;font-size:12px;overflow-wrap:anywhere}.kami .file-list,.kami .library-list{min-width:0}.kami .file-row{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:6px;border-bottom:1px solid var(--dsw-alias-border-l2);padding:7px 0}.kami .file-row>.feedback{grid-column:1/-1}.kami .file-row>.file-summary{grid-column:1/-1;margin:0;font-size:11px;line-height:1.5;color:var(--dsw-alias-label-tertiary)}.kami .file-row>.file-summary .badge{margin-left:6px}.kami .file-title{display:flex;gap:8px;justify-content:flex-start;text-align:left;min-width:0;font-size:12px;border:0}.kami .file-title>span:not(.badge){overflow-wrap:anywhere;flex:1}.kami .library-row{display:flex;align-items:center;flex-wrap:wrap;gap:10px;padding:13px 0;border-bottom:1px solid var(--dsw-alias-border-l2)}.kami .library-row>div:not(.feedback){flex:1;min-width:0}.kami .library-row strong{font-size:12px;overflow-wrap:anywhere}.kami .library-row p{font-size:11px;margin:5px 0}.kami .library-toggle{display:flex;align-items:center;gap:7px}.kami .library-row>.feedback{flex-basis:100%}.kami .learning-steps{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:5px}.kami .learning-steps>button{display:grid;gap:6px;align-content:start;min-width:0;padding:10px 5px;text-align:left;font-size:11px;background:var(--dsw-alias-bg-layer-2)}.kami .learning-steps>button[aria-pressed=true]{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-3)}.kami .learning-steps strong{font-size:11px;font-weight:600;overflow-wrap:anywhere}.kami .step-hint{font-size:10px;color:var(--dsw-alias-label-tertiary);line-height:1.45}.kami .candidate-picker select{width:100%}.kami .candidate-row{padding:12px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px}.kami .candidate-row[data-selected=true]{border-color:var(--dsw-alias-brand-primary)}.kami .candidate-row strong{font-size:12px}.kami .gate-metrics{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.kami .gate-metrics>div{display:grid;gap:7px;padding:14px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px}.kami .gate-metrics strong{font-size:23px;font-weight:600}.kami .gate-metrics span{font-size:11px;color:var(--dsw-alias-label-secondary)}.kami .metric-table{width:100%;border-collapse:collapse;font-size:12px}.kami .metric-table th,.kami .metric-table td{text-align:left;padding:9px 6px;border-bottom:1px solid var(--dsw-alias-border-l2)}.kami .metric-table th{font-size:11px;color:var(--dsw-alias-label-secondary);font-weight:500}
      .kami .review-layout[data-editing=true] .segment-editor{display:block}.kami .review-layout[data-editing=true] .review-index{display:none}.kami .review-back{margin-bottom:12px}
      .kami .library-row>.library-actions{flex:0 0 auto;display:flex;gap:4px;justify-content:flex-end}.kami .library-actions button{min-width:30px}
      .kami .file-row[data-selectable=true]{grid-template-columns:20px minmax(0,1fr) auto}.kami .file-select{display:flex;align-items:center;justify-content:center;align-self:stretch;cursor:pointer}
      .kami .settings-tabs{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px;padding:4px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-2)}.kami .settings-tabs>button{padding:8px 4px;font-size:12px;border-radius:6px}.kami .settings-tabs>button[aria-selected=true]{background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);font-weight:600;box-shadow:inset 0 -2px #82ad98}.kami button.stage{text-align:left;align-items:flex-start;white-space:normal}.kami .settings-heading p{margin-bottom:0}.kami .settings-content{min-width:0}.kami .settings-fields{gap:0;padding:16px}.kami .settings-fields .setting-field{display:grid;grid-template-columns:minmax(0,1fr) 100px;align-items:center;gap:16px;padding:16px 0;border-bottom:1px solid var(--dsw-alias-border-l2)}.kami .settings-fields .setting-field:first-child{padding-top:0}.kami .settings-fields .setting-field:last-child{padding-bottom:0;border-bottom:0}.kami .setting-field strong,.kami .qa-rule strong{font-size:13px;font-weight:500;color:var(--dsw-alias-label-primary)}.kami .setting-field p,.kami .qa-rule p{margin:5px 0 0}.kami .settings-footer{display:flex;align-items:center;justify-content:space-between;gap:12px;position:sticky;bottom:0;z-index:2;padding:12px 0;background:var(--dsw-alias-bg-layer-1);border-top:1px solid var(--dsw-alias-border-l2)}.kami .settings-footer>div{flex:1;min-width:0}.kami .settings-footer p{margin:0}.kami .settings-footer>button{flex:none}.kami .settings-footer .feedback{margin:4px 0 0}
      .kami input.settings-toggle{appearance:none;width:34px;height:20px;min-height:0;padding:2px;border:0;border-radius:999px;background:var(--dsw-alias-label-tertiary);cursor:pointer;justify-self:end;flex:none}.kami input.settings-toggle:before{content:"";display:block;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-bg-layer-2)}.kami input.settings-toggle:checked{background:var(--dsw-alias-brand-primary)}.kami input.settings-toggle:checked:before{transform:translateX(14px)}.kami input.settings-toggle:disabled{opacity:.5;cursor:default}.kami .qa-rule{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:14px;align-items:center;padding:16px 0;border-bottom:1px solid var(--dsw-alias-border-l2)}.kami .qa-rule:first-child{padding-top:0}.kami .qa-rule:last-child{padding-bottom:0;border-bottom:0}.kami .qa-rule-controls{display:grid;justify-items:end;gap:8px}.kami .qa-rule-controls label{display:flex;align-items:center;gap:7px;font-size:11px;white-space:nowrap}.kami .qa-rule-controls select{width:88px;font-size:12px}.kami .qa-rule[data-disabled=true] strong{color:var(--dsw-alias-label-secondary)}
      @container(min-width:620px){.kami .settings-tabs{grid-template-columns:repeat(6,minmax(0,1fr))}}@container(max-width:400px){.kami .settings-fields .setting-field{grid-template-columns:minmax(0,1fr) 76px;gap:10px}.kami .qa-rule{grid-template-columns:minmax(0,1fr)}.kami .qa-rule-controls{display:flex;align-items:center;justify-content:space-between}.kami .settings-footer{align-items:flex-start}.kami .settings-footer .muted{font-size:11px}}
      @container(max-width:400px){.kami #kami-settings-panel-model .setting-field{grid-template-columns:minmax(0,1fr) 100px}}
      .kami .file-row[data-selectable=true] .file-title{flex-wrap:wrap;align-items:center}.kami .file-row[data-selectable=true] .file-title>span:not(.badge){min-width:80px}.kami .compilation-badge{display:inline-flex;align-items:center;gap:4px;flex:0 0 auto;margin-left:auto;border-radius:999px;font-size:10px;border:1px solid var(--dsw-alias-border-l2)}.kami .compilation-badge:before{content:"";width:5px;height:5px;border-radius:50%;background:var(--dsw-alias-label-tertiary)}.kami .compilation-badge[data-state=ready]{border-color:#82ad98}.kami .compilation-badge[data-state=ready]:before{background:#5a9273}.kami .compilation-badge[data-state=pending]{border-color:#bd9962}.kami .compilation-badge[data-state=pending]:before{background:#ad7c32}.kami .compilation-badge[data-state=error]:before{background:var(--dsw-alias-state-error-primary)}
      .kami .file-list{container-type:inline-size}@container(max-width:500px){.kami .file-row[data-selectable=true] .file-title{display:grid;grid-template-columns:16px minmax(0,1fr);gap:4px 8px}.kami .file-row[data-selectable=true] .file-title>span:not(.badge){min-width:0}.kami .file-title>.compilation-badge{grid-column:2;justify-self:end}}
      .kami .primary{background:#174d40;border-color:#174d40;color:#f5efdf}.kami .primary:not(:disabled):hover{background:#23654f}.kami .type-tabs button[aria-pressed=true]{box-shadow:inset 0 -2px #82ad98}.kami .learning-steps>button[aria-pressed=true]{border-color:#82ad98;box-shadow:inset 0 2px #82ad98}.kami .segment-row[aria-pressed=true]{box-shadow:inset 3px 0 #82ad98}
      .kami .learning-view .stack>button,.kami .preview>button{justify-self:start}
      .kami .final-review .card{gap:10px}.kami .final-review p,.kami .final-review .metrics{margin:0}.kami .final-review details.card:not([open]){display:block}
      @container(min-width:860px){.kami .segment-editor{display:block}.kami .review-layout[data-editing=true] .review-index{display:block}.kami .review-back{display:none}.kami .review-layout{grid-template-columns:minmax(0,1.1fr) minmax(0,1fr)}.kami .review-list{max-height:520px}.kami .segment-editor{position:sticky;top:160px}}
      @container(min-width:620px){.kami .pairs{grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:20px}.kami .asset-row{grid-template-columns:minmax(0,1fr) minmax(0,1fr) auto;gap:18px}.kami .task-grid{display:grid;grid-template-columns:minmax(0,1fr);gap:22px;align-items:start}.kami .task-grid>.task-main{min-width:0}.kami .task-grid>.task-side{min-width:0}.kami .workspace-bar{padding-top:12px}.kami .body{padding:22px 24px 32px}.kami .masthead{padding-left:24px;padding-right:24px}.kami .quick-submit{justify-content:flex-start}.kami .review-toolbar select{flex:none;min-width:140px}}
      @container(min-width:900px){.kami .task-grid{grid-template-columns:minmax(0,1fr) 260px}}
      .kami .workflow-graph{margin:18px 0 20px}.kami .flow-group{padding:14px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1)}.kami .flow-group-title{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px;flex-wrap:wrap}.kami .flow-group-title strong{font-size:12px}.kami .flow-group-title>span{font-size:10px;color:var(--dsw-alias-label-tertiary)}.kami .flow-row{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}.kami .flow-batch .flow-row{grid-template-columns:repeat(2,minmax(0,1fr))}.kami button.flow-node{position:relative;display:flex;flex-direction:column;align-items:stretch;gap:8px;min-width:0;padding:12px;text-align:left;white-space:normal;border:1px solid var(--dsw-alias-border-l2);border-radius:9px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}.kami .flow-node:not(:last-child):after{content:"→";position:absolute;right:-14px;top:48%;color:var(--dsw-alias-label-tertiary);font-size:12px}.kami .flow-node-top{display:flex;justify-content:space-between;align-items:center;gap:4px}.kami .flow-number{display:grid;place-items:center;min-width:24px;height:24px;border-radius:50%;background:var(--dsw-alias-bg-layer-3);font-size:11px;font-weight:600}.kami .flow-status{font-size:10px;color:var(--dsw-alias-label-secondary)}.kami .flow-node strong{font-size:13px;font-weight:600}.kami .flow-hint{font-size:11px;line-height:1.6;color:var(--dsw-alias-label-secondary);flex:1}.kami .flow-count{font-size:10px;color:var(--dsw-alias-label-tertiary);padding-top:5px;border-top:1px solid var(--dsw-alias-border-l2)}.kami .flow-count b{font-size:16px;color:var(--dsw-alias-label-primary);font-weight:500}.kami .flow-node[data-status=completed] .flow-number{color:#287a58;background:color-mix(in srgb,#469b73 14%,var(--dsw-alias-bg-layer-2))}.kami .flow-node[data-status=in_progress]{border-color:#5b9a81;box-shadow:0 0 0 2px color-mix(in srgb,#5b9a81 10%,transparent)}.kami .flow-node[data-status=in_progress] .flow-number{color:#287a58;background:color-mix(in srgb,#469b73 14%,var(--dsw-alias-bg-layer-2))}.kami .flow-node[data-status=needs_attention]{border-color:#c99d59}.kami .flow-node[data-status=needs_attention] .flow-number{color:#9b641d;background:color-mix(in srgb,#c99d59 16%,var(--dsw-alias-bg-layer-2))}.kami .flow-bridge{display:flex;justify-content:center;align-items:center;gap:9px;padding:9px;font-size:10px;color:var(--dsw-alias-label-tertiary)}.kami .flow-bridge>span{font-size:18px}.kami .flow-note{font-size:10px;color:var(--dsw-alias-label-tertiary);margin:10px 2px 0}.kami .flow-node:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:3px}
      @container(max-width:460px){.kami .flow-row,.kami .flow-batch .flow-row{grid-template-columns:minmax(0,1fr);gap:14px}.kami button.flow-node{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:5px 10px;padding:10px 12px}.kami .flow-node-top{grid-column:1/-1}.kami .flow-hint{grid-column:1}.kami .flow-count{grid-column:2;grid-row:2/4;border:0;padding:0;align-self:center}.kami .flow-node:not(:last-child):after{content:"↓";right:50%;top:auto;bottom:-15px}.kami .flow-group-title>span{font-size:10px}.kami .flow-status{font-size:10px}}
      @container(max-width:360px){.kami .body{padding:14px 12px 22px}.kami .masthead{padding:14px 12px 0}.kami .connection-label{display:none}.kami h1{font-size:15px}.kami .project-chip{max-width:35%}.kami .card{padding:12px}.kami .stages{gap:4px}.kami .quick-submit{align-items:stretch;flex-direction:column}}
      .kami{--kami-accent:color-mix(in srgb,#82ad98 45%,var(--dsw-alias-label-primary));--kami-tint:color-mix(in srgb,#82ad98 9%,var(--dsw-alias-bg-layer-2));--kami-warning:color-mix(in srgb,#c99d59 55%,var(--dsw-alias-label-primary))}
      .kami .masthead{border-bottom:1px solid var(--dsw-alias-border-l2)}.kami nav.main-nav{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:6px;padding:0 0 12px;border:0}.kami .main-nav>button{padding:9px 6px;gap:8px;border-radius:10px}.kami .main-nav>button[aria-pressed=true]{background:var(--kami-tint);box-shadow:inset 0 0 0 1px color-mix(in srgb,#82ad98 65%,var(--dsw-alias-border-l2));color:var(--kami-accent)}
      .kami .page-heading{display:flex;align-items:center;gap:14px;padding:4px 0 8px;min-width:0}.kami .page-heading>div{min-width:0}.kami .page-heading h2{font-size:21px;letter-spacing:0}.kami .page-heading p{margin:5px 0 0;font-size:12px}.kami .page-icon,.kami .surface-icon{display:grid;place-items:center;flex:none;width:46px;height:46px;border:1px solid color-mix(in srgb,#82ad98 30%,var(--dsw-alias-border-l2));border-radius:14px;color:var(--kami-accent);background:var(--kami-tint)}.kami .surface-icon{width:38px;height:38px;border-radius:11px}.kami .panel-heading{display:flex;gap:12px;align-items:center}.kami .panel-heading p{margin:4px 0 0}
      .kami .card{border-radius:14px}.kami .card>summary{font-weight:600;color:var(--dsw-alias-label-primary)}.kami .batch-picker{grid-template-columns:auto minmax(0,1fr);align-items:center;gap:16px;padding:12px 16px}.kami .task-title{margin-top:12px}.kami .metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:8px}.kami .metrics>span{display:flex;flex-direction:column;gap:4px;padding:12px;border-radius:10px;background:var(--dsw-alias-bg-layer-1);font-size:11px}.kami .metrics strong{font-size:22px;line-height:1.2;font-variant-numeric:tabular-nums}.kami .badge,.kami .status-pill{border-radius:999px;padding:3px 8px}.kami .status-pill{font-size:11px;white-space:nowrap;background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-secondary)}
      .kami .section-tabs{display:flex;gap:6px;padding:6px;border-radius:12px;margin:0}.kami .section-tabs>button{flex:1 1 auto;gap:8px;padding:9px 10px;border:1px solid transparent;border-radius:8px;white-space:normal;text-align:left;min-width:0}.kami .section-tabs>button[aria-pressed=true]{background:var(--kami-tint);border-color:color-mix(in srgb,#82ad98 50%,var(--dsw-alias-border-l2));box-shadow:none;color:var(--kami-accent)}.kami .tab-copy{display:grid;gap:4px;min-width:0}.kami .tab-copy small{font-size:10px;font-weight:400;line-height:1.5;color:var(--dsw-alias-label-secondary)}
      .kami .flow-legacy{grid-column:1/-1;font-size:10px;color:var(--dsw-alias-label-secondary);line-height:1.6}.kami .flow-context-heading{display:flex;gap:10px;align-items:center}.kami .flow-context-heading>div{display:grid;gap:4px;flex:1;min-width:0}.kami .flow-context-heading strong{font-size:13px}.kami .flow-context .flow-number{width:30px;height:30px;flex:none}.kami .context-details{display:flex;gap:14px;justify-content:space-between;align-items:center;margin-top:12px;padding-top:10px;border-top:1px solid var(--dsw-alias-border-l2)}.kami .context-details>div{min-width:0;flex:1}.kami .context-details>button{flex:none}.kami .context-details p{margin:2px 0}.kami .context-coverage{font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary)}.kami .flow-context[data-status=in_progress]{border-color:#5b9a81}.kami .flow-context[data-status=needs_attention]{border-color:#c99d59}.kami .flow-context[data-status=needs_attention] .status-pill,.kami .flow-context[data-status=needs_attention] .flow-number,.kami .flow-node[data-status=needs_attention] .flow-number{color:var(--kami-warning);background:color-mix(in srgb,#c99d59 13%,var(--dsw-alias-bg-layer-2))}.kami .flow-context[data-status=completed] .status-pill,.kami .flow-context[data-status=completed] .flow-number,.kami .flow-node[data-status=completed] .flow-number,.kami .flow-node[data-status=in_progress] .flow-number{color:var(--kami-accent);background:color-mix(in srgb,#82ad98 16%,var(--dsw-alias-bg-layer-2))}
      .kami .retry-panel{background:var(--dsw-alias-bg-layer-2);gap:12px}.kami .retry-panel h3{display:flex;align-items:center;gap:8px}.kami .retry-panel p{margin:0}.kami .review-list{background:var(--dsw-alias-bg-layer-2);border-radius:12px}.kami .segment-editor{border-radius:14px}.kami .segment-heading{padding-bottom:10px;border-bottom:1px solid var(--dsw-alias-border-l2)}.kami .segment-number{width:30px;height:26px;border-radius:7px;background:var(--dsw-alias-bg-layer-1);display:grid;place-items:center;padding:0}.kami .source-label{font-weight:600}.kami .segment-editor .source-text{background:var(--dsw-alias-bg-layer-1);padding:10px 12px;border-radius:8px}
      .kami .qa-report .score-summary{display:grid;justify-items:center;gap:2px;min-width:64px;padding:9px;border-radius:12px;background:var(--kami-tint)}.kami .score-summary .muted{font-size:10px}.kami .report-pair{margin:10px 0}.kami .report-pair>div{padding:10px;background:var(--dsw-alias-bg-layer-2);border-radius:8px}.kami .issues li{border-color:color-mix(in srgb,#c99d59 65%,var(--dsw-alias-border-l2));padding-left:10px}.kami .resource-row,.kami .asset-row{padding:14px;margin-top:8px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1)}.kami .resource-row .resource-row{background:var(--dsw-alias-bg-layer-2)}.kami .resource-row>strong{font-size:13px;font-weight:600}.kami .export-panel>button,.kami .final-review>details>button{justify-self:start}.kami .task-record{padding:14px;margin-top:10px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1)}.kami .task-record .task-status{margin-bottom:6px}.kami .task-record strong{font-size:13px;font-weight:600}
      .kami .resource-compile{display:flex;align-items:center;gap:12px;flex-wrap:wrap;background:var(--kami-tint)}.kami .compile-copy{flex:1;min-width:130px}.kami .compile-copy p{margin:4px 0 0}.kami .resource-compile>.feedback{flex-basis:100%;margin:0}.kami .assets-view>.section-tabs{display:grid;grid-template-columns:repeat(4,minmax(0,1fr))}.kami .assets-view>.section-tabs>button{justify-content:flex-start}.kami .library-list{display:grid;gap:9px}.kami .library-row{border:1px solid var(--dsw-alias-border-l2);border-radius:10px;padding:12px;background:var(--dsw-alias-bg-layer-1)}.kami .library-title strong{font-size:13px}.kami .file-row{padding:10px 0}.kami .file-title{background:transparent}.kami .file-title svg{color:var(--kami-accent)}.kami .preview{border-radius:14px;border-color:color-mix(in srgb,#82ad98 50%,var(--dsw-alias-border-l2));background:var(--kami-tint)}
      .kami .learning-steps{gap:10px}.kami .learning-steps>button{position:relative;padding:14px 10px;border-radius:12px;gap:9px;justify-content:stretch}.kami .learning-steps>button>span:first-child{display:grid;place-items:center;width:26px;height:26px;border-radius:50%;background:var(--dsw-alias-bg-layer-1);font-size:11px}.kami .learning-steps>button[aria-pressed=true]{background:var(--kami-tint);border-color:#82ad98;box-shadow:none}.kami .learning-steps>button[aria-pressed=true]>span:first-child{background:color-mix(in srgb,#82ad98 22%,var(--dsw-alias-bg-layer-2));color:var(--kami-accent)}.kami .learning-steps strong{font-size:12px}.kami .automation-card{border-left:3px solid #82ad98;background:var(--kami-tint)}.kami .automation-card .section-heading{margin-bottom:0}.kami .automation-card p{margin:0}.kami .candidate-row{border-radius:12px;background:var(--dsw-alias-bg-layer-1)}.kami .gate-metrics>div{background:var(--dsw-alias-bg-layer-1);border-radius:12px}.kami .metric-table th{background:var(--dsw-alias-bg-layer-1)}
      .kami .qa-inputs label{gap:12px}.kami .input-heading{display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary)}.kami .qa-inputs textarea{min-height:240px}.kami .settings-tabs{grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;padding:0;border:0;background:transparent}.kami .settings-tabs>button{display:flex;justify-content:flex-start;align-items:center;text-align:left;gap:10px;padding:12px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-2);white-space:normal}.kami .settings-tabs>button[aria-selected=true]{border-color:#82ad98;background:var(--kami-tint);box-shadow:none;color:var(--kami-accent)}.kami .settings-tabs strong{font-size:12px;font-weight:500}.kami .settings-footer{border:1px solid var(--dsw-alias-border-l2);border-radius:12px;padding:12px;background:var(--dsw-alias-bg-layer-2);box-shadow:0 -3px 12px #00000005}.kami .settings-content>h3{display:flex;align-items:center;gap:8px}.kami .settings-content>h3:before{content:"";width:4px;height:14px;background:#82ad98;border-radius:4px}
      @container(min-width:800px){.kami .settings-tabs{grid-template-columns:repeat(4,minmax(0,1fr))}}
      @container(max-width:600px){.kami .main-nav>button{flex-direction:column;gap:5px;padding:8px 4px;font-size:11px}.kami .page-heading{align-items:flex-start;gap:11px}.kami .page-heading h2{font-size:19px}.kami .page-icon{width:40px;height:40px;border-radius:12px}.kami .page-heading p{font-size:11px}.kami .batch-picker{grid-template-columns:minmax(0,1fr);gap:7px}.kami .section-tabs>button{padding:8px;gap:6px;font-size:11px}.kami .assets-view>.section-tabs{grid-template-columns:repeat(2,minmax(0,1fr))}.kami .library-row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:10px}.kami .library-row>.library-toggle,.kami .library-row>.feedback{grid-column:1/-1}.kami .library-row>.library-actions{align-self:end}.kami .library-actions button{white-space:nowrap}.kami .settings-tabs{grid-template-columns:repeat(2,minmax(0,1fr))}.kami .settings-tabs>button{padding:10px;gap:8px}.kami .settings-tabs small{font-size:10px}.kami .learning-steps{grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}.kami .learning-steps>button{padding:10px;gap:6px}.kami .learning-steps .step-state{font-size:9px;padding:0 5px}.kami .learning-steps>button:nth-child(n+4){grid-column:span 1}.kami .context-details{flex-wrap:wrap;gap:9px}.kami .context-details>div{flex-basis:100%}.kami .flow-context-heading{flex-wrap:wrap}.kami .flow-context-heading .status-pill{margin-left:40px}.kami .flow-context-heading>div{flex-basis:calc(100% - 45px)}.kami .qa-inputs textarea{min-height:180px}.kami .section-heading{flex-wrap:wrap}.kami .settings-footer{flex-wrap:wrap}.kami .settings-footer>div{flex-basis:100%}.kami .metrics{grid-template-columns:repeat(2,minmax(0,1fr))}.kami .metrics strong{font-size:20px}.kami .resource-compile>button{margin-left:50px}}
      .kami .context-view{gap:14px}.kami .context-hero{display:grid;gap:14px;background:linear-gradient(135deg,var(--kami-tint),var(--dsw-alias-bg-layer-2));border-color:color-mix(in srgb,#82ad98 45%,var(--dsw-alias-border-l2))}
      .kami .context-hero-main{display:grid;grid-template-columns:auto minmax(0,1fr);gap:16px;align-items:center}.kami .context-ring{--p:0;width:84px;height:84px;border-radius:50%;display:grid;place-items:center;background:conic-gradient(var(--kami-accent,#174d40) calc(var(--p)*1%),var(--dsw-alias-bg-layer-3) 0);position:relative;flex:none}.kami .context-ring:after{content:"";position:absolute;inset:7px;border-radius:50%;background:var(--dsw-alias-bg-layer-2)}.kami .context-ring b{position:relative;z-index:1;font-size:16px}
      .kami .context-chips{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}.kami .context-chips .badge{background:var(--dsw-alias-bg-layer-2)}
      .kami .context-grid{display:grid;gap:14px;grid-template-columns:minmax(0,1fr)}.kami .context-doc dl{display:grid;grid-template-columns:auto minmax(0,1fr);gap:6px 12px;margin:0;font-size:12px}.kami .context-doc dt{color:var(--dsw-alias-label-tertiary)}.kami .context-doc dd{margin:0}
      .kami .context-summary{font-size:13px;line-height:1.8;white-space:pre-wrap;margin:0}
      .kami .context-sections{gap:0}.kami .context-section{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:12px;align-items:start;padding:12px 0;border-bottom:1px solid var(--dsw-alias-border-l2)}.kami .context-section:last-child{border-bottom:0}
      .kami .context-range{font:11px/1.6 ui-monospace,Consolas,monospace;color:var(--kami-accent);background:var(--kami-tint);border-radius:7px;padding:2px 7px;white-space:nowrap}.kami .context-section-head{display:flex;gap:8px;align-items:baseline;flex-wrap:wrap;font-size:12px}.kami .context-section p{margin:4px 0 0;font-size:12px;line-height:1.7;white-space:pre-wrap}
      .kami .context-note{display:grid;gap:4px;padding:10px 0;border-bottom:1px solid var(--dsw-alias-border-l2)}.kami .context-note:last-child{border-bottom:0}.kami .context-note p{margin:0;font-size:12px;line-height:1.7;white-space:pre-wrap}
      .kami .learning-meta{display:flex;flex-wrap:wrap;gap:6px 12px;align-items:center;font-size:11px;color:var(--dsw-alias-label-secondary)}.kami .asset-row>.term-scope{grid-column:1/-1;margin:0;font-size:11px;color:var(--dsw-alias-label-tertiary)}.kami .step-state{display:inline-flex;justify-self:start;align-items:center;gap:4px;font-size:10px;font-weight:600;line-height:1.6;padding:1px 7px;border-radius:999px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary)}.kami .step-state[data-state=running]{background:color-mix(in srgb,#82ad98 24%,var(--dsw-alias-bg-layer-2));color:var(--kami-accent,#174d40)}.kami .step-state[data-state=done]{background:color-mix(in srgb,#82ad98 16%,var(--dsw-alias-bg-layer-2));color:#1d6b4f}.kami .step-state[data-state=failed]{background:#fbe9e7;color:#b33e38}.kami .step-state[data-state=ready]{background:color-mix(in srgb,#82ad98 30%,var(--dsw-alias-bg-layer-2));color:#174d40}.kami .step-state[data-state=running]::before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor;animation:kami-pulse 1.2s ease-in-out infinite}.kami .progress-bar{height:6px;border-radius:999px;background:var(--dsw-alias-bg-layer-3);overflow:hidden;margin:4px 0}.kami .progress-bar>span{display:block;height:100%;border-radius:999px;background:var(--kami-accent,#174d40);transition:width .3s ease}.kami .progress-bar[data-indeterminate=true]>span{width:38%!important;animation:kami-indeterminate 1.2s ease-in-out infinite}.kami .progress-card{display:grid;gap:5px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1)}.kami .progress-card p{margin:0}.kami .automation-stage{display:flex;flex-wrap:wrap;gap:8px;align-items:center;font-size:11px;color:var(--dsw-alias-label-secondary)}@keyframes kami-pulse{0%,100%{opacity:.35}50%{opacity:1}}@keyframes kami-indeterminate{0%{transform:translateX(-100%)}100%{transform:translateX(300%)}}.kami .learning-files{display:flex;flex-wrap:wrap;gap:5px;margin-top:7px}.kami .file-chip{font-size:10px;line-height:1.6;padding:2px 8px;border-radius:999px;background:var(--dsw-alias-bg-layer-3);border:1px solid var(--dsw-alias-border-l2);max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.kami .file-chip.muted{color:var(--dsw-alias-label-tertiary)}
      .kami .metric-link{display:flex;flex-direction:column;gap:4px;align-items:flex-start;padding:12px;border-radius:10px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary) 35%,var(--dsw-alias-border-l2));background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 6%,var(--dsw-alias-bg-layer-1));font-size:11px;cursor:pointer;text-align:left;color:var(--dsw-alias-state-error-primary)}.kami .metric-link strong{font-size:22px;line-height:1.2;font-variant-numeric:tabular-nums}.kami .metric-link:hover{border-color:var(--dsw-alias-state-error-primary)}
      .kami .flow-progress{display:flex;align-items:center;gap:6px;font-size:10px;color:var(--dsw-alias-label-tertiary)}.kami .flow-progress progress{width:110px;max-width:100%;height:6px;accent-color:var(--kami-accent)}
      .kami .survey-scroll{max-height:300px;overflow:auto;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;padding:4px 12px;background:var(--dsw-alias-bg-layer-1)}
      .kami .survey-pending-row{display:grid;gap:4px;padding:10px 0;border-bottom:1px solid var(--dsw-alias-border-l2)}.kami .survey-pending-row:last-child{border-bottom:0}.kami .survey-pending-row p{margin:0;font-size:12px;line-height:1.6;white-space:pre-wrap}
      .kami .survey-pending-head{display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap}
      .kami .automation-meta{display:flex;flex-wrap:wrap;gap:6px 12px;font-size:11px;color:var(--dsw-alias-label-secondary)}.kami .automation-history>div{display:grid;gap:0}.kami .automation-history article{display:grid;grid-template-columns:auto minmax(0,1fr);gap:10px;font-size:11px;padding:6px 0;border-top:1px dashed var(--dsw-alias-border-l2)}.kami .automation-history article p{margin:0}
      @container(max-width:600px){.kami .context-hero-main{grid-template-columns:minmax(0,1fr);justify-items:start}.kami .context-section{grid-template-columns:minmax(0,1fr)}.kami .context-section>button{justify-self:start}}
    `;
    const markPaths = [
      ["M13 19h20l9 9v23a4 4 0 0 1-4 4H13a4 4 0 0 1-4-4V23a4 4 0 0 1 4-4Z", "#82ad98"],
      ["M29 9h16l10 10v25a4 4 0 0 1-4 4H29a4 4 0 0 1-4-4V13a4 4 0 0 1 4-4Z", "#f5efdf"],
      ["M45 9v10h10Z", "#c8b98e"],
      ["M32 26h16v3H32zm0 7h11v3H32Z", "#174d40"]
    ];
    function BrandMark({ size = 32, mono = false }) {
      return h("svg", { width: size, height: size, viewBox: "0 0 64 64", fill: "none", "aria-hidden": true, focusable: "false" },
        !mono && h("rect", { width: 64, height: 64, rx: 15, fill: "#174d40" }),
        ...(mono ? [h("path", { key: "sheets", d: "M21 20H12v33h27v-7M27 10h17l10 10v25H27V10Zm17 0v10h10M34 27h12M34 34h9", stroke: "currentColor", strokeWidth: 4, strokeLinejoin: "round", strokeLinecap: "round" })]
          : markPaths.map(([d, fill], index) => h("path", { key: index, d, fill }))),
        !mono && h("path", { d: "M15 43h20m-5-5 5 5-5 5", stroke: "#f5efdf", strokeWidth: 3, strokeLinecap: "round", strokeLinejoin: "round" }));
    }
    function Glyph({ name, size = 16 }) {
      const paths = { tasks: "M4 4h12v14H4zM7 8h6M7 12h6", resources: "M3 6h6l2 2h6v9H3z", assets: "m3 6 7-3 7 3-7 3-7-3Zm0 4 7 3 7-3M3 14l7 3 7-3", refresh: "M16 8a6 6 0 1 0 0 5M16 3v5h-5", plus: "M10 4v12M4 10h12", arrow: "M4 10h12M11 5l5 5-5 5", folder: "M3 6h6l2 2h6v9H3z",
        context: "M3 4h5l2 2 2-2h5v12h-5l-2 2-2-2H3V4Zm7 2v12M5 8h2m-2 4h2m6-4h2m-2 4h2", check: "m4 10 4 4 8-8M3 3h8M3 3v14h14v-6", learning: "M4 16h12M5 13V9m5 4V6m5 7V3M3 5l4-2 4 1 6-2", settings: "M3 5h14M3 10h14M3 15h14M7 3v4m6 1v4m-6 1v4", logs: "M5 4h11l3 3v13H5zM8 9h8M8 13h8M8 17h5", overview: "M3 3h6v6H3zM12 3h5v6h-5zM3 12h6v5H3zM12 12h5v5h-5z", export: "M10 2v10m-4-4 4 4 4-4M3 12v5h14v-5", search: "M14 8a6 6 0 1 1-12 0 6 6 0 0 1 12 0Zm-2 5 5 5", terms: "M3 4h14M7 4v13M13 4v13M4 10h12", model: "M5 5h10v10H5zM8 8h4v4H8zM7 2v3m6-3v3M7 15v3m6-3v3M2 7h3m-3 6h3m10-6h3m-3 6h3" };
      return h("svg", { width: size, height: size, viewBox: "0 0 20 20", fill: "none", "aria-hidden": true }, h("path", { d: paths[name] || paths.tasks, stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round", strokeLinejoin: "round" }));
    }
    function Button({ children, onClick, primary, disabled, busy, small, quiet, title, className = "" }) {
      return h("button", { type: "button", onClick, title, disabled: disabled || busy, "aria-busy": busy || undefined, className: `${primary ? "primary" : ""} ${small ? "small" : ""} ${quiet ? "quiet" : ""} ${className}` }, children);
    }
    function Feedback({ model, name, retry, t, hidePending = false }) {
      const operation = model.view.operations[name];
      if (!operation) return null;
      return h(React.Fragment, null,
        operation.compilation && h("div", { className: "feedback" }, `${operation.compilation.local ? t("已在本地编译") + " " + operation.compilation.local + " · " : ""}${t("已提交编译")} ${operation.compilation.queued} · ${t("未变化，跳过")} ${operation.compilation.skipped}`),
        ...(operation.compilation?.failures || []).map((failure, index) => h("div", { className: "feedback error", key: index, role: "alert" }, `${failure.path}: ${failure.error}`)),
        operation.pending && !hidePending && (name !== "task-list" || !model.view.knownFiles) && h("div", { className: "feedback", role: "status" }, t("准备中…")),
        operation.error && h("div", { className: "feedback error", role: "alert" }, operation.error, retry && h(Button, { onClick: retry, small: true }, t("重试"))),
        operation.message && h("div", { className: "feedback", role: "status" }, t(operation.message)));
    }
    const stateWords = { ready: "待开始", pending: "待开始", queued: "等待中", running: "运行中", in_progress: "正在处理", paused: "已暂停", completed: "已完成", done: "已完成", needs_attention: "需要处理", failed: "已失败", error: "已失败", review: "需要处理", not_started: "未开始", waiting: "等待中", disabled: "已关闭", blocked: "等待条件", abandoned: "已取消" };
    const stateText = (value, t) => t(stateWords[value] || value || "未开始");
    const timeText = (value) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString([], { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—";
    // 语境分析里的文本类型沿用服务端 CONTENT_TYPES 的中文标签。
    const contextPurposeLabels = { verse: "诗词 / 韵文", narrative: "故事 / 叙事", codex: "图鉴 / 设定集", marketing: "宣发文案", announcement: "正式公告", item_name: "游戏内道具名", item_description: "游戏内道具描述", store: "商店 / 商品说明", ui: "UI / 系统提示", tutorial: "教程 / 操作指引", rules: "活动规则", dialogue: "剧情对白", social: "社媒短文案", general: "待分类文本" };
    const contextPurposeLabel = (value, t) => t(contextPurposeLabels[value] || contextPurposeLabels.general);
    const fileLabel = (file) => String(file || "").split(/[\\/]/u).filter(Boolean).pop() || String(file || "");
    const sizeText = (bytes) => Number(bytes) >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : Number(bytes) >= 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${Number(bytes) || 0} B`;
    const scopeArgs = (model, token, extra = {}) => model.body(extra, token);
    function Empty({ title, description, artwork, t }) {
      return h("div", { className: "empty" }, artwork && h(BrandMark, { size: 58 }), h("h3", null, t(title)), description && h("p", null, t(description)));
    }
    function PageHeading({ icon, title, description, t }) {
      return h("header", { className: "page-heading" }, h("span", { className: "page-icon" }, h(Glyph, { name: icon, size: 22 })),
        h("div", null, h("h2", null, t(title)), h("p", null, t(description))));
    }
    function SectionTabs({ items, value, onChange, label, t }) {
      return h("div", { className: "type-tabs section-tabs", "aria-label": t(label) }, ...items.map(([key, title, icon, hint]) =>
        h("button", { type: "button", key, "aria-label": t(title), "aria-pressed": value === key, onClick: () => onChange(key) },
          h(Glyph, { name: icon }), h("span", { className: "tab-copy" }, h("span", null, t(title)), hint != null && h("small", null, hint)))));
    }
    function useSection(model, name, load, dependencies = []) {
      useEffect(() => { model.loadSection(name, load); }, [model, model.scopeKey, model.visible, ...dependencies]);
      return model.view.sections[name];
    }
    function Pager({ offset, total, size = 20, onChange, t }) {
      if (!total) return null;
      return h("div", { className: "pagination" }, h(Button, { small: true, disabled: offset === 0, onClick: () => onChange(Math.max(0, offset - size)) }, t("上一页")),
        h("span", { className: "muted" }, `${offset + 1}–${Math.min(offset + size, total)} / ${total}`),
        h("label", { className: "page-jump" }, t("页"), h("input", { type: "number", min: 1, max: Math.ceil(total / size), value: Math.floor(offset / size) + 1, "aria-label": t("跳转页码"), onChange: (event) => onChange((Math.max(1, Math.min(Math.ceil(total / size), Number(event.target.value) || 1)) - 1) * size) })),
        h(Button, { small: true, disabled: offset + size >= total, onClick: () => onChange(offset + size) }, t("下一页")));
    }
    function KamiPanelPresence({ useKamiMounted, useSessions, openWorkbench, closeWorkbench }) {
      const sessionId = useKamiMounted((value) => value);
      const preset = useSessions((state) => state.byId[sessionId]?.projectionValues?.agentPreset);
      useEffect(() => {
        if (preset === "kami-translator") openWorkbench(sessionId);
        else if (preset) closeWorkbench(sessionId);
      }, [sessionId, preset, openWorkbench, closeWorkbench]);
      return null;
    }
    function WorkbenchOpener({ sessionId, useSessions, openWorkbench, t }) {
      const preset = useSessions((state) => state.byId[sessionId]?.projectionValues?.agentPreset);
      if (preset !== "kami-translator") return null;
      const label = t("打开 Kami 翻译工作台");
      return h("button", { type: "button", title: label, "aria-label": label, onClick: () => openWorkbench(sessionId), style: { width: 28, height: 28, border: 0, borderRadius: 8, cursor: "pointer", font: "inherit", color: "var(--dsw-alias-label-secondary)", background: "transparent", display: "inline-grid", placeItems: "center" } }, h(BrandMark, { size: 21, mono: true }));
    }
    function WorkbenchGuide({ t, onStart }) {
      const [failed, setFailed] = useState(false);
      return h("main", { className: "kami", "aria-label": t("Kami 翻译工作台") }, h("style", null, css),
        h("div", { className: "empty" }, h(BrandMark, { size: 58 }), h("h3", null, t("需要 Kami 翻译会话")),
          h("p", null, t("当前会话不是 Kami 翻译会话。请新建或切换到 Kami 翻译会话，再打开这个标签页。")),
          onStart && h(Button, { primary: true, onClick: () => { if (!onStart()) setFailed(true); } }, t("新建 Kami 翻译会话")),
          failed && h("p", { className: "error", role: "alert" }, t("当前 DSH 不支持从侧栏新建会话，请在开始页选择 Kami 翻译预设。"))));
    }
    function WorkbenchTab(props) {
      const preset = props.useSessions((state) => state.byId[props.sessionId]?.projectionValues?.agentPreset);
      const { tab } = props.useTabInfo();
      const t = props.t || ((key) => key);
      // 非 Kami 会话也保留右侧栏入口：给出明确引导，而不是一扇空白标签页。
      return preset === "kami-translator" ? h(Workbench, { ...props, key: props.sessionId, visible: tab.visible }) : h(WorkbenchGuide, { t, onStart: props.startKamiSession });
    }
    function WorkbenchTitle({ useTabInfo }) {
      const { tab } = useTabInfo();
      return h("span", { style: { display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 } }, h(BrandMark, { size: 16, mono: true }), tab.title);
    }
    function BindingForm({ model, t, close }) {
      const [existing, setExisting] = useState(model.view.projectId), [name, setName] = useState("");
      useSection(model, "projects", async (token) => { const value = await model.request({ path: "/api/projects" }, token); model.projects = value.projects || []; return value; });
      const bind = (args) => model.perform("binding", async (token) => {
        await model.request({ action: "workspace", actionType: "bind", ...args }, token);
        await model.refresh(); close();
      });
      return h("section", { className: "card binding" }, h("h3", null, t("项目绑定")), h("p", { className: "muted" }, t("请明确选择已有 Kami 项目，或创建一个新项目。")),
        h("div", { className: "button-row" }, h("select", { value: existing, "aria-label": t("选择已有项目"), onChange: (event) => setExisting(event.target.value), style: { flex: 1 } }, h("option", { value: "" }, t("选择已有项目")), ...model.projects.map((project) => h("option", { key: project.id, value: project.id }, project.name))), h(Button, { disabled: !existing, busy: model.view.operations.binding?.pending, onClick: () => bind({ projectId: existing }) }, t("绑定项目"))),
        h("div", { className: "button-row" }, h("input", { value: name, placeholder: t("新项目名称"), "aria-label": t("新项目名称"), onChange: (event) => setName(event.target.value) }), h(Button, { disabled: !name.trim(), busy: model.view.operations.binding?.pending, onClick: () => bind({ name: name.trim() }) }, t("新建并绑定"))),
        h(Feedback, { model, name: "binding", t }), model.view.projectId && h(Button, { quiet: true, onClick: close }, t("关闭")));
    }
    function QuickBatch({ model, t }) {
      const [path, setPath] = useState(""), [excluded, setExcluded] = useState([]), [previewId, setPreviewId] = useState("");
      const config = model.workspace?.config || {};
      const enabledResources = resourceSelection(config, model.workspace?.libraries);
      const selectedResources = () => Object.fromEntries(resourceFields.map(({ field }) => [field, enabledResources[field].filter((item) => !excluded.includes(`${field}:${item}`))]));
      const withResources = Object.values(selectedResources()).some((items) => items.length);
      const agentCreate = () => model.ask(`请为工作区原文件 ${JSON.stringify(path.trim())} 创建 Kami 翻译批次，供我预览，先不要启动翻译。本批次资源为 ${JSON.stringify(selectedResources())}。术语和 TM 使用已编译结果；待编译时由 Agent 理解原件后编译。风格指南使用关联时编译的完整正文，尚未编译的指南优先完成编译。参考资料按需查阅原件。不创建纯文本转换副本，不正式入库。`, "agent-create");
      const create = () => model.perform("create", async (token) => {
        const resources = selectedResources();
        const value = await model.request({ action: "file", purpose: "translation", path: path.trim(), resources, projectId: token.view.projectId }, token);
        setPreviewId(value.batchId); await model.select(value.batchId); await model.refresh();
      });
      return h("details", { className: "card", open: !model.view.run || undefined }, h("summary", null, t("快捷建批")),
        h("form", { className: "quick-form", onSubmit: (event) => { event.preventDefault(); withResources ? agentCreate() : create(); } },
          h("p", { className: "muted" }, t("在主会话中描述任务，也可以在此指定工作区文件。")),
          h("label", null, t("待译文件路径"), h("input", { value: path, placeholder: "source/dialogue.docx", onChange: (event) => { setPath(event.target.value); setPreviewId(""); } })),
          h("details", null, h("summary", null, t("本批次资源")), h("p", { className: "muted" }, t("仅覆盖本批次选择，不修改工作区默认资源。")), h("div", { className: "resource-checks" }, ...resourceFields.map(({ field, label }) => h("fieldset", { key: field }, h("legend", null, t(label)),
            ...enabledResources[field].map((item) => { const key = `${field}:${item}`; return h("label", { key }, h("input", { type: "checkbox", checked: !excluded.includes(key), onChange: (event) => setExcluded(event.target.checked ? excluded.filter((value) => value !== key) : [...excluded, key]) }), item); }), !enabledResources[field].length && h("span", { className: "muted" }, t("尚未关联文件")))))),
          h("div", { className: "quick-submit" }, h(Button, { primary: true, disabled: !path.trim(), busy: model.view.operations[withResources ? "agent-create" : "create"]?.pending, onClick: withResources ? agentCreate : create }, h(Glyph, { name: "plus" }), t(withResources ? "交给 Agent 建批" : "解析并创建批次")), withResources && h(Button, { small: true, quiet: true, disabled: !path.trim(), busy: model.view.operations.create?.pending, onClick: create }, t("直接解析建批")), h("p", { className: "muted" }, t("创建后先预览原文，再开始翻译。"))),
          h(Feedback, { model, name: "create", retry: create, t }), h(Feedback, { model, name: "agent-create", t }), previewId && h("p", { className: "muted", role: "status" }, t("资源已冻结"), " · ", previewId)));
    }
    function Snapshot({ run, t }) {
      const snapshot = run.runnerOptions?.workspaceSnapshot;
      return h("details", { className: "snapshot" }, h("summary", null, t("已冻结的任务资源")), !snapshot ? h("p", { className: "muted" }, t("旧版任务 · 沿用原有资源")) : h(React.Fragment, null,
        h("p", { className: "muted" }, t(snapshot.styleGuideMode === "agent-native" ? "原文、术语和 TM 沿用此版本；风格指南和参考资料直接读取当前原件。" : "原文、术语、TM 和风格指南沿用此版本；参考资料按需读取当前原件。")),
        h("p", { className: "muted" }, t("创建时间"), " · ", timeText(snapshot.createdAt)),
        ...[snapshot.source && { ...snapshot.source, purpose: "translation" }, ...(snapshot.resources || [])].filter(Boolean).map((resource, index) => h("div", { className: "snapshot-row", key: `${resource.purpose}:${resource.path}:${index}` },
          h("strong", null, resource.path), h("span", { className: "muted" }, t(resourceFields.find((item) => item.purpose === resource.purpose)?.label || "原文文件"), " · ", sizeText(resource.size), resource.reader === "pending" && ` · ${t("待编译，本批未使用")} · ${resource.reason}`), h("code", null, resource.hash ? `SHA-256 ${resource.hash}` : resource.version))),
        h("code", null, snapshot.id)));
    }
    function WorkflowGraph({ run, t, review, reports, children }) {
      const selected = run.segments.filter(item => item.selected !== false), total = selected.length;
      const translated = selected.filter(item => item.status === "done" && item.translation?.trim()), legacy = translated.filter(item => !item.result?.stages).length;
      const draftFirst = !translated.length || translated.some(item => item.result?.stages?.draftQa);
      const proofread = ["proofreading", "校对润色", draftFirst ? "结合初稿提示校对并保存译文" : "核对准确性，让中文自然流畅"];
      const oldQa = translated.filter(item => item.result?.stages && !item.result.stages.draftQa);
      const mixed = draftFirst && oldQa.length > 0;
      const oldCompleted = oldQa.filter(item => item.result.stages.localQa?.status === "completed").length;
      const qa = mixed ? ["draftQa", "逐段 QA", "按各段使用的流程统计"] : draftFirst ? ["draftQa", "初稿 QA", "筛出明确问题，交给校对"] : ["aiQa", "本地 QA", "检查术语、数字与格式"];
      const phaseKeys = draftFirst ? ["draftQa", "proofreading"] : ["proofreading", "localQa"];
      const completed = [translated.length, ...phaseKeys.map(key =>
        translated.filter(item => item.result?.stages?.[key]?.status === "completed").length)];
      const draftCompleted = completed[1];
      if (mixed) completed[1] += oldCompleted;
      const rows = [["translation", "翻译", "理解原文，生成初稿"], ...(draftFirst ? [qa, proofread] : [proofread, qa]),
        ["qualityReport", "一致性校对", "统一全批用词与表达"], ["termSurvey", "术语普查", "核对本批术语与参考译法"]];
      const card = ([key, label, hint], index) => {
        const stage = run.workflow?.[key] || {};
        let status = stage.status || "not_started";
        if (key === "draftQa") status = (translated.some(item => item.result?.stages?.draftQa?.status === "failed") || oldQa.some(item => item.result.stages.localQa?.status === "failed")) ? "needs_attention" : completed[index] ? "completed" : "not_started";
        if (index > 0 && index < 3 && ["completed", "not_started"].includes(status)) {
          if (legacy === translated.length && legacy && !completed[index]) status = "legacy";
          else if (status === "completed" && completed[index] < total) status = "partial";
        }
        const needsAttention = status === "needs_attention" || key === "proofreading" && selected.some(proofreadRetryable);
        const followup = needsAttention && (key === "qualityReport" || key === "termSurvey");
        const warning = followup && (key === "qualityReport" ? run.qualityReport?.warning : run.termSurvey?.warning);
        const failures = followup && (key === "qualityReport" ? run.consistencyRetryCount : surveyFailureCount(run.termSurvey));
        // 一致性/术语普查的进度来自后台任务；待核对的术语修订单独计数，不当失败。
        const percent = ["qualityReport", "termSurvey"].includes(key) && Number.isFinite(Number(stage.percent)) ? Math.max(0, Math.min(100, Number(stage.percent))) : null;
        const pending = key === "termSurvey" ? Number(run.termSurvey?.coverage?.pendingRepairs ?? run.termSurvey?.repair?.skipped?.length) || 0 : 0;
        return h("button", { type: "button", className: "flow-node", key, "data-status": needsAttention ? "needs_attention" : status,
          onClick: ["translation", "draftQa", "proofreading"].includes(key) ? review : () => reports(key), "aria-label": t(`查看${label}详情`), title: stage.message || t(hint) },
          h("span", { className: "flow-node-top" }, h("span", { className: "flow-number", "aria-hidden": true }, status === "completed" ? "✓" : needsAttention ? "!" : String(index + 2).padStart(2, "0")),
            h("span", { className: "flow-status" }, needsAttention ? stateText("needs_attention", t) : status === "legacy" ? t("旧版记录") : status === "partial" ? t("部分完成") : stateText(status, t))),
          h("strong", null, t(label)), h("span", { className: "flow-hint" }, followup ? warning || stage.message || t(hint) : t(hint)),
          percent != null && (status === "in_progress" || (percent > 0 && percent < 100)) && h("span", { className: "flow-progress" }, h("progress", { max: 100, value: percent, "aria-label": t("阶段进度") }), `${percent}%`),
          failures > 0 && h("span", { className: "flow-count" }, `${failures} ${t("项待处理")}`),
          pending > 0 && h("span", { className: "flow-count" }, `${pending} ${t("处待核对")}`),
          index < 3 && h("span", { className: "flow-count" }, h("b", null, completed[index]), ` / ${total} ${t("段")}`),
          mixed && key === "draftQa" && h("span", { className: "flow-legacy" }, t("初稿 QA"), " ", draftCompleted, " · ", t("旧版校对后 QA"), " ", oldCompleted),
          index > 0 && index < 3 && legacy > 0 && h("span", { className: "flow-legacy" }, `${legacy} ${t("段旧版译文未记录此阶段")}`));
      };
      return h("section", { className: "workflow-graph", "aria-label": t("翻译流程") },
        children, h("div", { className: "flow-bridge" }, h("span", { "aria-hidden": true }, "↓"), t("带入全文语境")),
        h("div", { className: "flow-group" }, h("div", { className: "flow-group-title" }, h("strong", null, t("逐段处理")), h("span", null, t("当前段完成后，再进入下一段"))),
          h("div", { className: "flow-row" }, ...rows.slice(0, 3).map(card))),
        h("div", { className: "flow-bridge" }, h("span", { "aria-hidden": true }, "↓"), t("全部译段处理完成")),
        h("div", { className: "flow-group flow-batch" }, h("div", { className: "flow-group-title" }, h("strong", null, t("全批检查")), h("span", null, t("按顺序执行"))),
          h("div", { className: "flow-row" }, ...rows.slice(3).map((row, index) => card(row, index + 3)))),
        h("p", { className: "flow-note" }, t("重试只执行所选阶段，完成后即结束。")));
    }
    function ContextAnalysis({ model, run, t, review }) {
      const brief = run.contextBrief, id = run.batchId;
      const busy = run.contextBriefPending || model.view.operations[`context-brief:${id}`]?.pending;
      const failed = brief?.status === "failed" || Boolean(brief?.warning) || Boolean(brief?.coverage && brief.coverage.covered < brief.coverage.total);
      const command = (failedOnly = false) => model.perform(`context-brief:${id}`, async (token) => {
        token.view.operations[`context-brief:${id}`].failedOnly = failedOnly;
        await model.invoke(`/api/batch/run/${encodeURIComponent(id)}/context-brief`, "POST", scopeArgs(model, token, failedOnly ? { failedOnly } : {}), token);
        await model.loadRun(token, id);
      });
      const [expanded, setExpanded] = useState(50);
      const percent = Math.max(0, Math.min(100, Number(brief?.coverage?.percent) || 0));
      const sections = [...(brief?.sections || [])].sort((left, right) => left.from - right.from);
      const notes = brief?.notes || [], crossRefs = brief?.crossRefs || [];
      const jump = (segmentId) => { if (segmentId) review(segmentId); };
      const rangeText = (section) => section.from === section.to ? `#${section.from}` : `#${section.from}–#${section.to}`;
      return h("section", { className: "stack context-view", "aria-label": t("语境分析") },
        h("section", { className: "card context-hero" },
          h("div", { className: "context-hero-main" },
            h("span", { className: "context-ring", style: { "--p": String(percent) }, role: "img", "aria-label": `${percent}%` }, h("b", null, `${percent}%`)),
            h("div", { className: "stack" },
              h("div", { className: "section-heading" }, h("h3", null, t("语境分析")), h("span", { className: "badge" }, t(busy ? "分析中" : brief?.status === "ready" ? "已完成" : failed ? "分析未完成" : "尚未开始"))),
              h("p", { className: "muted" }, t("通读全文，识别内容分区与跨段关联；翻译时按分区带入。")),
              h("div", { className: "context-chips" },
                brief?.documentType && h("span", { className: "badge" }, contextPurposeLabel(brief.documentType.purpose, t)),
                brief?.coverage && h("span", { className: "badge" }, `${t("已覆盖")} ${brief.coverage.covered} / ${brief.coverage.total} ${t("段")}`),
                sections.length > 0 && h("span", { className: "badge" }, `${sections.length} ${t("个分区")}`),
                brief?.model && h("span", { className: "badge" }, brief.model),
                brief?.version && h("span", { className: "badge" }, `v${brief.version}`),
                brief?.generatedAt && h("span", { className: "badge" }, timeText(brief.generatedAt))))),
          h("div", { className: "button-row" },
            brief?.retryParts?.failed?.length > 0 && !brief.editedAt && h(Button, { small: true, primary: true, disabled: busy, onClick: () => command(true) }, `${t("仅重试失败分片")} (${brief.retryParts.failed.length})`),
            h(Button, { small: true, busy, disabled: busy, onClick: () => command() }, t(busy ? "语境分析中" : brief?.status === "ready" ? "重新分析语境" : "开始语境分析"))),
          brief?.warning && h("p", { className: "feedback error", role: "alert" }, brief.warning),
          h(Feedback, { model, name: `context-brief:${id}`, retry: !busy ? () => command(model.view.operations[`context-brief:${id}`]?.failedOnly === true) : undefined, t })),
        brief?.status === "ready" ? h("div", { className: "stack" },
          h("div", { className: "context-grid" },
            h("section", { className: "card stack context-doc" }, h("h3", null, t("文档判断")),
              brief.documentType?.summary && h("p", { className: "context-summary" }, brief.documentType.summary),
              h("dl", null,
                brief.documentType?.audience && h(React.Fragment, null, h("dt", null, t("目标读者")), h("dd", null, brief.documentType.audience)),
                brief.documentType?.tone && h(React.Fragment, null, h("dt", null, t("整体语气")), h("dd", null, brief.documentType.tone)),
                h("dt", null, t("文本类型")), h("dd", null, contextPurposeLabel(brief.documentType?.purpose, t)))),
            sections.length > 0 && h("section", { className: "card stack context-sections" },
              h("div", { className: "section-heading" }, h("h3", null, t("内容分区")), h("span", { className: "muted" }, `${sections.length} ${t("个分区")}`)),
              ...sections.slice(0, expanded).map((section) => h("article", { className: "context-section", key: `${section.from}-${section.to}` },
                h("span", { className: "context-range" }, rangeText(section)),
                h("div", null,
                  h("div", { className: "context-section-head" }, h("strong", null, contextPurposeLabel(section.purpose, t)), section.tone && h("span", { className: "muted" }, section.tone)),
                  section.note && h("p", null, section.note)),
                h(Button, { small: true, quiet: true, disabled: !run.segments[section.from - 1], onClick: () => jump(run.segments[section.from - 1]?.id) }, t("查看译段")))),
              sections.length > expanded && h(Button, { small: true, quiet: true, onClick: () => setExpanded(expanded + 100) }, `${t("显示其余")} ${sections.length - expanded} ${t("个分区")}`))),
          (notes.length > 0 || crossRefs.length > 0) && h("div", { className: "context-grid" },
            notes.length > 0 && h("section", { className: "card stack" }, h("h3", null, t("分区备注")),
              ...notes.map((note, index) => h("div", { className: "context-note", key: index }, h("p", null, note.text), note.ids?.length > 0 && h(Button, { small: true, quiet: true, onClick: () => jump(note.ids[0]) }, t("查看相关译段"))))),
            crossRefs.length > 0 && h("section", { className: "card stack" }, h("h3", null, t("跨段关联")),
              ...crossRefs.map((ref, index) => h("div", { className: "context-note", key: index }, h("p", null, ref.note), ref.ids?.length > 0 && h(Button, { small: true, quiet: true, onClick: () => jump(ref.ids[0]) }, t("查看相关译段")))))))
          : h("section", { className: "card stack" }, h("h3", null, t("还没有语境分析")), h("p", { className: "muted" }, t(run.requiresBrief ? "这批原文需要先完成语境分析才能开始翻译。" : "短文件可按需分析，帮助理解全文。")), h(Button, { primary: true, disabled: busy, busy, onClick: () => command() }, t("开始语境分析"))));
    }
    function TaskSummary({ model, run, t, review, exportFile, reports, context }) {
      const selected = run.segments.filter((segment) => segment.selected !== false), done = selected.filter((segment) => segment.status === "done" && segment.translation?.trim()).length;
      const failedSegments = selected.filter(segmentFailed), failed = failedSegments.length, firstFailedId = failedSegments[0]?.id || "";
      const problems = selected.reduce((count, segment) => count + issuesOf(segment).length, 0);
      const locked = editingLocked(run), pending = model.dirty(), id = run.batchId;
      const translated = selected.filter((segment) => segment.status === "done" && segment.translation?.trim());
      const qaFailed = translated.some(item => qaRetryable(item, false)), proofreadFailed = translated.some(proofreadRetryable);
      const retryFailed = selected.filter((segment) => segment.retryTranslationReason && !segment.accepted).length;
      const brief = run.contextBrief, briefBusy = run.contextBriefPending || model.view.operations[`context-brief:${id}`]?.pending;
      const briefFailed = brief?.status === "failed" || Boolean(brief?.warning) || (brief?.coverage && brief.coverage.covered < brief.coverage.total);
      const command = (verb, failedOnly = false) => model.perform(`${verb}:${id}`, async (token) => {
        token.view.operations[`${verb}:${id}`].failedOnly = failedOnly;
        await model.invoke(`/api/batch/run/${encodeURIComponent(id)}/${verb}`, "POST", scopeArgs(model, token, failedOnly ? { failedOnly } : {}), token);
        await model.loadRun(token, id);
      });
      return h("section", { className: "card" }, h("div", { className: "task-status" }, h("span", { className: "muted" }, t("当前任务")), h("span", { className: "badge" }, stateText(briefBusy ? "in_progress" : briefFailed ? "needs_attention" : run.workflow?.overall?.status || run.runState || "ready", t))),
        h("h2", { className: "task-title" }, run.filename || id), h("progress", { max: Math.max(1, selected.length), value: done, "aria-label": t("翻译进度") }),
        done > 0 && ["mqxliff", "xliff"].includes(run.format) && h("p", { className: "muted" }, t(finalReviewStatus(run.runnerOptions?.reviewFinal))),
        h("div", { className: "metrics" }, h("span", null, h("strong", null, `${done}/${selected.length}`), t("段")), h("span", null, h("strong", null, problems), t("问题")),
          failed > 0 && h("button", { type: "button", className: "metric-link error", title: t("查看失败句段"), onClick: () => review(firstFailedId, "failed") }, h("strong", null, failed), t("失败"))),
        failed > 0 && h("div", { className: "attention-banner" }, h("span", null, `${failed} ${t("段翻译失败")}`), h(Button, { small: true, onClick: () => review(firstFailedId, "failed") }, t("查看并重试"))),
        h(WorkflowGraph, { run, t, review, reports },
          h("section", { className: "flow-group flow-context", "aria-label": t("语境分析"), "data-status": briefBusy ? "in_progress" : briefFailed ? "needs_attention" : brief?.status === "ready" ? "completed" : "not_started" },
            h("div", { className: "flow-context-heading" }, h("span", { className: "flow-number", "aria-hidden": true }, briefBusy ? h(Glyph, { name: "context" }) : briefFailed ? "!" : brief?.status === "ready" ? "✓" : "01"),
              h("div", null, h("strong", null, t("语境分析")), h("span", { className: "flow-hint" }, t("通读全文，识别内容分区与跨段关联"))),
              h("span", { className: "status-pill" }, t(briefBusy ? "分析中" : briefFailed ? "分析未完成" : brief?.status === "ready" ? "已完成" : run.requiresBrief ? "尚未开始" : "可选"))),
            h("div", { className: "context-details" }, h("div", null,
              brief?.coverage && h("p", { className: "context-coverage" }, `${t("已覆盖")} ${brief.coverage.covered} / ${brief.coverage.total} ${t("段")}`),
              h("p", { className: "muted" }, t(!run.requiresBrief && !brief ? "短文件可按需分析，帮助理解全文。" : brief?.retryParts?.failed?.length ? "只补失败分片时会保留其他分片的分析结果。" : "重新分析全文，保留现有译文。修改模型设置后可在这里重试。"))),
              brief?.retryParts?.failed?.length > 0 && !brief.editedAt && h(Button, { primary: true, small: true, disabled: locked || pending || briefBusy, onClick: () => command("context-brief", true) }, `${t("仅重试失败分片")} (${brief.retryParts.failed.length})`),
              h(Button, { onClick: () => command("context-brief"), busy: briefBusy, disabled: locked || pending || briefBusy, small: true }, t(briefBusy ? "语境分析中" : briefFailed ? "重新分析全部语境" : brief?.status === "ready" ? "重新分析语境" : "开始语境分析")),
              context && h(Button, { small: true, quiet: true, onClick: context }, t("查看语境分析"))),
            brief?.warning && h("p", { className: "feedback error", role: "alert" }, brief.warning),
            briefFailed && !brief?.retryParts && !brief?.editedAt && !brief.warning?.includes("原文或分片已变化") && h("p", { className: "muted" }, t("旧报告未记录失败位置，无法单独重试。")),
            h(Feedback, { model, name: `context-brief:${id}`, retry: !locked && !pending ? () => command("context-brief", model.view.operations[`context-brief:${id}`]?.failedOnly === true) : undefined, t }))),
        h("div", { className: "button-row" }, ["running", "queued"].includes(run.runState)
          ? h(Button, { onClick: () => command("pause"), busy: model.view.operations[`pause:${id}`]?.pending }, t("暂停"))
          : done === selected.length && selected.length && !locked ? h(Button, { primary: true, disabled: pending || model.view.operations[`qa:${id}`]?.pending, busy: model.view.operations[`retry-qa:${id}`]?.pending, onClick: qaFailed ? () => command("retry-qa") : review }, t(qaFailed ? "重试未完成 QA" : "检查译文"))
          : h(Button, { primary: true, onClick: () => command("start"), busy: model.view.operations[`start:${id}`]?.pending, disabled: locked || pending || model.view.operations[`qa:${id}`]?.pending || run.contextBriefPending || (run.requiresBrief && run.contextBrief?.status !== "ready") }, h(Glyph, { name: "arrow" }), t(locked ? "等待当前阶段结束" : done ? "继续翻译" : "开始翻译")),
          h(Button, { onClick: () => model.save(), disabled: !pending || locked, busy: model.view.operations.save?.pending }, t("保存修改")),
          done > 0 && h(Button, { onClick: exportFile, disabled: locked || pending, quiet: true }, t("工作区导出"))),
        h("div", { className: "button-row" }, retryFailed > 0 && h(Button, { onClick: () => model.retry("retry-translation"), disabled: locked || pending || run.contextBriefPending, busy: model.view.operations[`retry-translation:${id}`]?.pending }, `${t("重试全部翻译失败")} (${retryFailed})`),
          proofreadFailed && h(Button, { onClick: () => model.retry("retry-proofreading"), disabled: locked || pending || run.contextBriefPending, busy: model.view.operations[`retry-proofreading:${id}`]?.pending }, t("重试未完成校对")),
          qaFailed && h(Button, { onClick: () => model.retry("retry-qa"), disabled: locked || pending || run.contextBriefPending, busy: model.view.operations[`retry-qa:${id}`]?.pending }, t("重试全部未完成 QA"))),
        h(Feedback, { model, name: `retry-proofreading:${id}`, t }),
        h(Feedback, { model, name: `retry-translation:${id}`, t }),
        run.workflow?.overall?.status === "in_progress" && h("p", { className: "muted" }, run.workflow.overall.message),
        h(Feedback, { model, name: `start:${id}`, retry: () => command("start"), t }), h(Feedback, { model, name: `pause:${id}`, retry: () => command("pause"), t }), h(Feedback, { model, name: `retry-qa:${id}`, retry: () => command("retry-qa"), t }), h(Feedback, { model, name: "save", retry: () => model.save(), t }), h(Snapshot, { run, t }));
    }
    function QaReport({ report, t, label = "质量报告", review }) {
      if (!report) return null;
      const issues = [...(report.segments || []).flatMap((segment) => segment.issues || []), ...(report.alignmentIssues || [])];
      return h("section", { className: "card qa-report" }, h("div", { className: "section-heading" }, h("h3", null, t(label)), h("div", { className: "score-summary" }, h("span", { className: "score" }, reportScore(report) ?? "—"), h("span", { className: "muted" }, t("QA 分数")))),
        report.fallbackReason && h("p", { className: "error", role: "alert" }, report.fallbackReason), reportScore(report) == null && h("p", { className: "muted" }, t("报告没有评分")),
        report.sourceKind === "batch" && h("p", { className: "muted" }, t("规则检查"), " · ", (report.segments || []).filter((segment) => segment.aiQaStatus === "deterministic_only").length, " / ", report.segmentCount || 0),
        reportScore(report) == null && h("p", { className: "muted" }, t((report.segments || []).some(item => item.aiQaStatus === "proofread_only") && !report.fallbackReason ? "校对稿可按需手动检查" : "检查未完成，不表示通过")),
        ...(report.segments || []).filter((segment) => segment.issues?.length || segment.fallbackReason || segment.aiQaFallbackReason).map((segment, index) => h("article", { className: "resource-row", key: segment.id || index }, h("strong", null, `#${segment.index || index + 1}`), h("div", { className: "pairs report-pair" }, h("div", null, h("span", { className: "muted" }, t("原文")), h("p", { className: "source-text" }, segment.source)), h("div", null, h("span", { className: "muted" }, t("译文")), h("p", { className: "source-text" }, segment.translation))), (segment.fallbackReason || segment.aiQaFallbackReason) && h("p", { className: "error" }, segment.fallbackReason || segment.aiQaFallbackReason),
          h("ul", { className: "issues" }, ...(segment.issues || []).map((issue, issueIndex) => h("li", { key: issueIndex }, h("p", null, issue.message || issue.description || ""), issue.suggestion && h("p", null, issue.suggestion)))), review && h(Button, { small: true, onClick: () => review(segment.id) }, t("查看译段")))),
        h("ul", { className: "issues" }, ...(report.alignmentIssues || []).map((issue, index) => h("li", { key: index }, issue.message || ""))), !issues.length && h("p", { className: "muted" }, t("暂无已记录问题")));
    }
    function surveyFailureCount(survey) {
      // 模型 QA 未通过的修订进"待核对"，不再算失败项；只有 TM 查询/对齐失败需要重试。
      return survey?.coverage?.failedTerms || 0;
    }
    function TaskReports({ model, run, t, initial = "aiQa", review }) {
      const [tab, setTab] = useState(initial), [offset, setOffset] = useState(0), [skipOffset, setSkipOffset] = useState(0), id = run.batchId, key = `qa:${id}`;
      const load = (token) => model.invoke(model.path(`/api/qa/batch/${encodeURIComponent(id)}`, {}, token), "GET", undefined, token);
      const qa = useSection(model, key, load, [id, run.updatedAt]);
      const quality = run.qualityReport, report = quality?.report, survey = run.termSurvey;
      const findings = quality?.findings || [], terms = survey?.terms || [];
      const qualityWarning = !run.workflow?.qualityReport?.qaResolved && quality?.warning;
      const surveyKey = `term-survey:${id}`;
      const consistencyKey = `consistency-check:${id}`;
      const consistencyAgain = (failedOnly = false) => model.perform(consistencyKey, async (token) => {
        token.view.operations[consistencyKey].failedOnly = failedOnly;
        await model.invoke(`/api/batch/run/${encodeURIComponent(id)}/consistency-check`, "POST", scopeArgs(model, token, { failedOnly }), token);
        await model.loadRun(token, id);
      });
      const surveyFailures = surveyFailureCount(survey);
      const skippedRepairs = survey?.repair?.skipped || [];
      const surveyAgain = (failedOnly = false) => model.perform(surveyKey, async (token) => {
        token.view.operations[surveyKey].failedOnly = failedOnly;
        await model.invoke(`/api/batch/run/${encodeURIComponent(id)}/term-survey`, "POST", scopeArgs(model, token, { failedOnly }), token);
        await model.loadRun(token, id);
      });
      return h("section", { className: "stack", "aria-label": t("质量与复查详情") }, h(SectionTabs, { label: "报告类型", value: tab, onChange: (value) => { setTab(value); setOffset(0); setSkipOffset(0); }, t, items: [["aiQa", "质量报告", "check"], ["qualityReport", "一致性复查", "search"], ["termSurvey", "术语普查", "terms"]] }),
        tab === "aiQa" && h(React.Fragment, null, h(Feedback, { model, name: `section:${key}`, retry: () => model.loadSection(key, load), t }), qa && h(QaReport, { report: qa, t, review })),
        tab === "qualityReport" && h("section", { className: "card stack" }, h("h3", null, t("一致性复查")), h("p", { className: "muted" }, run.workflow?.qualityReport?.message || t("尚未开始")), qualityWarning && h("p", { className: "error", role: "alert" }, qualityWarning),
          h("div", { className: "button-row" }, run.consistencyRetryCount > 0 && h(Button, { primary: true, onClick: () => consistencyAgain(true), busy: model.view.operations[consistencyKey]?.pending, disabled: editingLocked(run) || model.dirty() }, `${t("仅重试一致性失败项")} (${run.consistencyRetryCount})`), h(Button, { onClick: () => consistencyAgain(), busy: model.view.operations[consistencyKey]?.pending, disabled: editingLocked(run) || model.dirty() }, t(report || qualityWarning ? "重新检查全部一致性" : "开始一致性检查"))), h(Feedback, { model, name: consistencyKey, retry: !editingLocked(run) && !model.dirty() ? () => consistencyAgain(model.view.operations[consistencyKey]?.failedOnly === true) : undefined, t }),
          qualityWarning && !run.consistencyRetryCount && !quality?.repair?.failedChunks && h("p", { className: "muted" }, t("旧报告未记录失败位置，无法单独重试。")),
          report ? h(React.Fragment, null, h("p", { className: "muted" }, timeText(report.generatedAt)), h("div", { className: "metrics" }, ...[["模型 QA", report.coverage?.modelQa], ["QA 未完成", report.coverage?.qaIncomplete], ["事实问题", report.facts?.issueCount], ["建议人工复查", report.humanReview?.suggested]].map(([label, value]) => h("span", { key: label }, h("strong", null, value ?? "—"), t(label)))),
            h("p", null, `${t("保护标记")} ${report.protectedTokens?.preserved ?? 0} / ${report.protectedTokens?.total ?? 0} · ${t("精确术语采用")} ${report.terms?.applied ?? 0} / ${report.terms?.expectedUses ?? 0}`),
            ...(report.humanReview?.reasons || []).map((item) => h("p", { key: item.reason }, `${item.reason} · ${item.count}`)),
            ...findings.slice(offset, offset + 20).map((finding, index) => h("article", { className: "resource-row", key: index }, h("strong", null, finding.detail), h("p", null, finding.suggestion), ...(finding.evidence || []).map((item, i) => h("p", { className: "muted", key: i }, item.ref, item.note ? ` · ${item.note}` : "")), ...(finding.ids || []).map((segmentId) => h(Button, { small: true, key: segmentId, onClick: () => review(segmentId) }, `${t("查看译段")} #${run.segments.findIndex((item) => String(item.id) === String(segmentId)) + 1}`)))),
            !findings.length && h("p", { className: "muted" }, t("暂无已记录的一致性问题")), h(Pager, { offset, total: findings.length, onChange: setOffset, t })) : h(Empty, { title: "尚无一致性报告", description: "批次检查完成后可在这里查看结果。", t })),
        tab === "termSurvey" && h("section", { className: "card stack" }, h("h3", null, t("术语普查")), h("p", { className: "muted" }, run.workflow?.termSurvey?.message || t("尚未开始")), survey?.warning && h("p", { className: "error", role: "alert" }, survey.warning),
          h("div", { className: "button-row" }, surveyFailures > 0 && survey?.repair?.verifiedMemoryOnly && h(Button, { primary: true, onClick: () => surveyAgain(true), busy: model.view.operations[surveyKey]?.pending, disabled: editingLocked(run) || model.dirty() || run.segments.some(segment => segment.accepted) }, `${t("仅重试术语失败项")} (${surveyFailures})`), h(Button, { onClick: () => surveyAgain(), busy: model.view.operations[surveyKey]?.pending, disabled: editingLocked(run) || model.dirty() || run.segments.some((segment) => segment.accepted === true) }, t(survey?.generatedAt ? "重新普查全部术语" : "查 TM 并统一译法"))), h(Feedback, { model, name: surveyKey, retry: !editingLocked(run) && !model.dirty() && !run.segments.some(segment => segment.accepted) ? () => surveyAgain(model.view.operations[surveyKey]?.failedOnly === true) : undefined, t }),
          surveyFailures > 0 && !survey?.repair?.verifiedMemoryOnly && h("p", { className: "muted" }, t("旧报告未记录可安全重试的术语修订。")),
          survey?.coverage?.markedTerms != null && h("p", { className: "muted" }, `标记 ${survey.coverage.markedTerms} 条 · 已核对 ${survey.coverage.checkedTerms} 条 · 译文统一 ${survey.repair?.changed?.length || 0} 处${skippedRepairs.length ? ` · 待核对 ${skippedRepairs.length} 处` : ""}`),
          skippedRepairs.length > 0 && h("section", { className: "card stack survey-pending" },
            h("div", { className: "section-heading" }, h("h3", null, t("待核对")), h("span", { className: "badge" }, `${skippedRepairs.length} ${t("处")}`)),
            h("p", { className: "muted" }, t("模型 QA 未通过或修订未生效的句子保留原译文；这里给出具体原因，可逐条查看译段。")),
            h("div", { className: "survey-scroll", role: "region", "aria-label": t("待核对明细") },
              ...skippedRepairs.slice(skipOffset, skipOffset + 50).map((item, index) => h("article", { className: "survey-pending-row", key: `${item.segmentId || index}:${item.source || index}` },
                h("div", { className: "survey-pending-head" }, h("strong", null, item.source || t("未知术语")), item.segmentId && h(Button, { small: true, quiet: true, onClick: () => review(item.segmentId) }, t("查看译段"))),
                h("p", { className: "muted" }, item.reason || t("未记录原因"))))),
            h(Pager, { offset: skipOffset, total: skippedRepairs.length, size: 50, onChange: setSkipOffset, t })),
          ...terms.slice(offset, offset + 20).map((item) => h("article", { className: "resource-row stack term-survey-row", key: item.source }, h("strong", null, `${item.source} → ${item.suggestedTarget}`), h("p", { className: "muted" }, item.reason), h("p", null, `${t("术语库登记")} · ${item.library?.found ? item.library.target : t("尚未入库")}`),
            item.tm && h("div", { className: "stack" }, h("p", null, `${item.tm.status === "matched" ? (item.tm.role === "master" ? "主 TM 命中" : "参考 TM 命中") : "待定"} · ${item.tm.reason}`),
              h("p", { className: "muted" }, `翻译期临时译法：${item.initialTarget}`),
              item.tm.evidence?.length > 0 && h("details", null, h("summary", null, `TM 依据 · ${item.tm.evidence.length} 条`), ...item.tm.evidence.map((evidence, index) => h("div", { className: "resource-row", key: index }, h("strong", null, evidence.libraryName || (evidence.role === "master" ? "主 TM" : "参考 TM")), h("p", null, `${evidence.source} → ${evidence.translation}`), h("p", { className: "muted" }, evidence.target ? `对应术语：${evidence.target}` : "对应关系待核对", evidence.sourceFile ? ` · ${evidence.sourceFile}` : ""))))),
            item.outcome && h("p", null, t({ auto_written: "已写入", pending_review: "待核对", skipped: "已跳过" }[item.outcome.action] || item.outcome.action), " · ", item.outcome.target, item.outcome.reason ? ` · ${item.outcome.reason}` : ""),
            ...(item.machine?.samples || []).map((sample) => h("div", { className: "pairs", key: sample.id }, h("p", null, t("机器稿"), " · ", sample.machine), h("p", null, t("人工终稿"), " · ", sample.human || t("尚未关联")), h(Button, { small: true, onClick: () => review(sample.id) }, t("查看译段")))))),
          !terms.length && h(Empty, { title: survey?.generatedAt ? "尚无翻译期标记术语" : "尚无术语普查结果", t }), h(Pager, { offset, total: terms.length, onChange: setOffset, t })));
    }
    function ReviewPanel({ model, run, t, initialSelected = "", initialFilter = "all", reports }) {
      const [filter, setFilter] = useState(initialFilter), [offset, setOffset] = useState(Math.max(0, Math.floor(run.segments.findIndex((item) => item.id === initialSelected) / 20) * 20)), [selected, setSelected] = useState(initialSelected), [query, setQuery] = useState(""), [editing, setEditing] = useState(Boolean(initialSelected));
      const id = run.batchId, qaKey = `qa:${id}`;
      const [checked, setChecked] = useState([]);
      const locked = editingLocked(run) || run.contextBriefPending || model.view.operations[qaKey]?.pending || model.view.operations.save?.pending || model.view.operations[`retry-translation:${id}`]?.pending || model.view.operations[`retry-qa:${id}`]?.pending || model.view.operations[`retry-proofreading:${id}`]?.pending;
      const canRetry = (item) => item.selected !== false && !item.accepted;

      const checkedIds = checked.filter((id) => run.segments.some((item) => item.id === id && canRetry(item)));
      const checkedQa = run.segments.filter((item) => checkedIds.includes(item.id) && qaRetryable(item)).map((item) => item.id);
      const failedCount = run.segments.filter((item) => canRetry(item) && item.retryTranslationReason).length;
      const qaCount = run.segments.filter(item => qaRetryable(item, false)).length;
      const checkedProofread = run.segments.filter(item => checkedIds.includes(item.id) && proofreadRetryable(item)).map(item => item.id);
      const proofreadCount = run.segments.filter(proofreadRetryable).length;
      // 重试一条失败句段后，直接跳到下一条还没处理的失败句段，不用再回概览找。
      const retry = async (verb, ids) => {
        const result = await model.retry(verb, ids);
        if (!result.ok) return;
        setChecked([]);
        const updated = model.view.run;
        if (verb !== "retry-translation" || filter !== "failed" || !updated) return;
        const next = updated.segments.find((item) => segmentFailed(item) && !ids.includes(item.id));
        if (!next) return;
        setFilter("failed"); setQuery(""); setOffset(Math.floor(updated.segments.indexOf(next) / 20) * 20); setSelected(next.id); setEditing(true);
      };
      const page = reviewPage(run.segments, { filter, query, offset, selectedId: selected }), current = page.selected, segment = current?.segment;
      const issueSegments = run.segments.filter((item) => issuesOf(item).length);
      const failedSegments = run.segments.filter(segmentFailed);
      const locateFailed = (direction) => {
        const index = failedSegments.findIndex((item) => item.id === segment?.id);
        const origin = index < 0 ? direction > 0 ? -1 : 0 : index;
        const next = failedSegments[(origin + direction + failedSegments.length) % failedSegments.length];
        if (!next) return;
        setFilter("failed"); setQuery(""); setOffset(Math.floor(run.segments.indexOf(next) / 20) * 20); setSelected(next.id); setEditing(true);
      };
      const locate = (direction) => {
        const index = issueSegments.findIndex((item) => item.id === segment?.id);
        const origin = index < 0 ? direction > 0 ? -1 : 0 : index;
        const next = issueSegments[(origin + direction + issueSegments.length) % issueSegments.length];
        if (!next) return;
        setFilter("all"); setQuery(""); setOffset(Math.floor(run.segments.indexOf(next) / 20) * 20); setSelected(next.id); setEditing(true);
      };
      const inspect = () => model.perform(qaKey, async (token) => {
        const value = await model.invoke("/api/auto-qa", "POST", scopeArgs(model, token, { batchId: id, source: run.segments.map((item) => item.source).join("\n"), translation: run.segments.map((item) => item.translation || "").join("\n") }), token);
        token.view.sections[qaKey] = value; await model.saveQaResults(value, token, id);
      });
      const savedReport = () => reports("aiQa");
      return h("section", { className: "stack" }, h("div", { className: "section-heading" }, h("h3", null, t("译文检查")), h("span", { className: "muted" }, `${page.total} / ${run.segments.length} ${t("段")}`, failedSegments.length > 0 && ` · ${failedSegments.length} ${t("段失败")}`)),
        h("div", { className: "review-toolbar" }, h("input", { type: "search", value: query, placeholder: t("搜索原文、译文或段号"), "aria-label": t("搜索译段"), onChange: (event) => { setQuery(event.target.value); setOffset(0); setEditing(false); } }),
          h("select", { value: filter, "aria-label": t("译段筛选"), onChange: (event) => { setFilter(event.target.value); setOffset(0); setEditing(false); } }, ...[["all", "全部译段"], ["failed", "仅看失败"], ["issues", "仅看问题"], ["pending", "尚未翻译"]].map(([value, label]) => h("option", { key: value, value }, t(label))))),
        h("div", { className: "button-row" }, h(Button, { small: true, onClick: inspect, disabled: locked || model.dirty() || !run.segments.some((item) => item.translation?.trim()) }, t("检查本批次")), h(Button, { small: true, quiet: true, onClick: savedReport }, t("查看上次报告")),
          issueSegments.length > 0 && h(React.Fragment, null, h(Button, { small: true, quiet: true, onClick: () => locate(-1) }, t("上个问题")), h(Button, { small: true, quiet: true, onClick: () => locate(1) }, t("下个问题"))),
          failedSegments.length > 0 && h(React.Fragment, null, h(Button, { small: true, quiet: true, onClick: () => locateFailed(-1) }, t("上个失败")), h(Button, { small: true, quiet: true, onClick: () => locateFailed(1) }, t("下个失败")))),
        h("section", { className: "card stack retry-panel", "aria-label": t("句段重试") }, h("h3", null, h(Glyph, { name: "refresh" }), t("句段重试")), h("p", { className: "muted" }, t("可跨页勾选句段。翻译重试会重新翻译并自动校对；校对重试只修订现有译文，本地 QA 只检查。整批补齐后自动进入一致性检查。")),
          h("div", { className: "button-row" }, h(Button, { small: true, disabled: locked, onClick: () => setChecked([...new Set([...checkedIds, ...page.items.filter(({ segment }) => canRetry(segment)).map(({ segment }) => segment.id)])]) }, t("勾选本页")),
            h(Button, { small: true, quiet: true, disabled: locked || !checkedIds.length, onClick: () => setChecked([]) }, `${t("清空勾选")} (${checkedIds.length})`),
            h(Button, { small: true, disabled: locked || model.dirty() || !checkedIds.length, onClick: () => retry("retry-translation", checkedIds) }, `${t("批量重试翻译")} (${checkedIds.length})`),
            h(Button, { small: true, disabled: locked || model.dirty() || !checkedProofread.length, onClick: () => retry("retry-proofreading", checkedProofread) }, `${t("仅重试所选校对")} (${checkedProofread.length})`),
            h(Button, { small: true, disabled: locked || model.dirty() || !checkedQa.length, onClick: () => retry("retry-qa", checkedQa) }, `${t("仅重试所选 QA")} (${checkedQa.length})`)),
          h("div", { className: "button-row" }, h(Button, { small: true, disabled: locked || model.dirty() || !failedCount, onClick: () => retry("retry-translation") }, `${t("重试全部翻译失败")} (${failedCount})`),
            h(Button, { small: true, disabled: locked || model.dirty() || !proofreadCount, onClick: () => retry("retry-proofreading") }, `${t("重试全部未完成校对")} (${proofreadCount})`),
            h(Button, { small: true, disabled: locked || model.dirty() || !qaCount, onClick: () => retry("retry-qa") }, `${t("重试全部未完成 QA")} (${qaCount})`)),
          h(Feedback, { model, name: `retry-proofreading:${id}`, t }), h(Feedback, { model, name: `retry-translation:${id}`, t }), h(Feedback, { model, name: `retry-qa:${id}`, t })),
        h(Feedback, { model, name: qaKey, retry: inspect, t }), h(Feedback, { model, name: `section:${qaKey}`, retry: savedReport, t }),
        model.view.sections[qaKey] && h("details", { className: "rule" }, h("summary", null, t("上次保存的质量报告")), h(QaReport, { report: model.view.sections[qaKey], t })),
        h("div", { className: "review-layout", "data-editing": editing }, h("div", { className: "review-index" }, h("div", { className: "review-list", "aria-label": t("译段列表") }, ...page.items.map(({ segment: item, number }) => h("div", { className: "segment-select-row", key: item.id },
          h("input", { type: "checkbox", "aria-label": `${t("勾选句段")} ${number}`, checked: checkedIds.includes(item.id), disabled: locked || !canRetry(item), onChange: (event) => setChecked(event.target.checked ? [...checkedIds, item.id] : checkedIds.filter((id) => id !== item.id)) }),
          h("button", { type: "button", className: "segment-row", "aria-pressed": segment?.id === item.id, onClick: () => { setSelected(item.id); setEditing(true); } },
          h("span", { className: "segment-number" }, `#${number}`), h("span", { className: "segment-excerpts" }, h("span", null, item.source), h("span", { className: "muted" }, item.translation || t("尚未翻译"))), h("span", { className: "badge" }, item.draft ? t("未保存") : issuesOf(item).length ? `${issuesOf(item).length} ${t("问题")}` : stateText(item.status, t)))))),
          h(Pager, { offset: page.offset, total: page.total, onChange: setOffset, t })),
          segment && h("article", { className: "segment segment-editor", key: segment.id }, h(Button, { small: true, quiet: true, className: "review-back", onClick: () => setEditing(false) }, t("返回译段列表")), h("div", { className: "segment-heading" }, h("strong", null, `#${current.number}`), h("span", null, segment.draft ? t("待重新检查") : qaLabel(segment).startsWith("模型 QA · ") ? `${t("模型 QA")} · ${qaLabel(segment).split(" · ")[1]}` : t(qaLabel(segment)))),
            locked && h("p", { className: "muted" }, t("执行中只读；阶段结束后可编辑译文。")),
            h("div", { className: "pairs" }, h("div", null, h("span", { className: "source-label" }, t("原文")), h("p", { className: "source-text" }, segment.source)), h("label", null, h("span", { className: "source-label" }, t("译文")), h("textarea", { value: segment.translation || "", readOnly: locked, "aria-label": `${t("译文")} ${current.number}`, onChange: (event) => model.edit(segment.id, event.target.value) }))),
            h("ul", { className: "issues" }, ...issuesOf(segment).map((issue, index) => h("li", { key: index }, issue.message || issue.description || ""))),
            h("div", { className: "segment-footer" }, h("span", { className: "muted" }, t(segment.accepted && !segment.draft ? segment.result?.humanReview?.source === "external-review-import" ? "已关联人工终稿" : "人工确认" : "人工审校在 memoQ 完成，之后关联本地终稿。"))),
            h("div", { className: "button-row" }, h(Button, { primary: true, small: true, onClick: () => model.save(), disabled: !model.dirty() || locked, busy: model.view.operations.save?.pending }, t("保存修改")),
              h(Button, { small: true, onClick: () => retry("retry-translation", [segment.id]), disabled: locked || model.dirty() || !canRetry(segment) }, t("重试此句翻译")),
              proofreadRetryable(segment) && h(Button, { small: true, onClick: () => retry("retry-proofreading", [segment.id]), disabled: locked || model.dirty() }, t("仅重试此句校对")),
              qaRetryable(segment) && h(Button, { small: true, onClick: () => retry("retry-qa", [segment.id]), disabled: locked || model.dirty() }, t(qaRetryStage(segment) === "modelQa" ? "重试此句模型 QA" : segment.result?.stages?.localQa?.status === "optional" ? "手动检查此句 QA" : "仅重试此句 QA"))), h(Feedback, { model, name: "save", t }))),
        !page.total && h(Empty, { title: "此筛选下没有译段", t }));
    }
    function ExportPanel({ model, run, t, onFinal, review }) {
      const [path, setPath] = useState(""), id = run.batchId, key = `export:${id}`, receipt = model.view.exports[id];
      const [conflict, setConflict] = useState(null), [overwriteArmed, setOverwriteArmed] = useState(false);
      const issues = run.exportIssues || [], repairKey = `export-repair:${id}`;
      const busy = editingLocked(run) || model.dirty() || run.contextBriefPending;
      const canExport = !issues.length && !busy && !model.view.operations[`qa:${id}`]?.pending && run.segments.some(segment => segment.translation?.trim());
      const repair = () => model.ask(`请修复当前 Kami 批次的导出问题。用 kami_workbench GET /api/batch/run/${encodeURIComponent(id)}/export-repair?projectId=${encodeURIComponent(model.view.projectId)} 查看问题（在 path 查询串用 offset、limit 分页，工具的 offset 固定为 0；修复后列表会缩短，重新查询第一页，跳过已人工确认的段）。逐段对照原文与现译，保留语义及原有标签顺序。只对该列表中未人工确认的段，POST /api/batch/run/${encodeURIComponent(id)}/export-repair，body 为 {projectId:${JSON.stringify(model.view.projectId)}, segmentId, before:读取的完整旧译文, translation:修复译文}。失败请报告具体原因。最后再 GET 核对剩余数量，无须整批翻译或导出。`, repairKey);
      const diagnose = () => model.ask(`请排查 Kami 当前批次 ${JSON.stringify(id)} 的导出错误 ${JSON.stringify(model.view.operations[key]?.error)}。先核实工作区输出文件和后台导出任务，确认文件是否已经生成。检查已保存的原文件和错误记录，说明失败原因和处理结果；如有 XLIFF 标签问题，使用本批次 export-repair 接口逐段修复。保留已有文件，避免重复写出或重跑翻译。`, repairKey);
      const write = (mode) => model.perform(key, async (token) => {
        const result = await model.request({ action: "export", batchId: id, projectId: token.view.projectId, mode: "writeback", outputPath: path.trim(), ...(mode ? { conflict: mode } : {}) }, token);
        if (result?.conflict) { setConflict(result.conflict); setOverwriteArmed(false); return; }
        setConflict(null); setOverwriteArmed(false);
        token.view.exports[id] = { ...result, at: new Date().toISOString() };
      });
      return h("section", { className: "card stack export-panel" }, h("div", { className: "panel-heading" }, h("span", { className: "surface-icon" }, h(Glyph, { name: "export", size: 22 })), h("div", null, h("h3", null, t("工作区导出")), h("p", { className: "muted" }, t("将本批次译文写回文件，保存到工作区。")))),
        h("label", null, t("导出路径"), h("input", { value: path, placeholder: `${model.workspace?.config?.outputDirectory || "outputs"}/`, onChange: (event) => setPath(event.target.value) })),
        h("p", { className: "muted" }, t("留空使用工作区默认输出目录；同名文件会提示覆盖或改名。")),
        conflict && h("div", { className: "notice stack", role: "alert" }, h("strong", null, t("同名文件已存在")), h("p", null, h("code", null, conflict.path)),
          h("p", { className: "muted" }, conflict.protected ? conflict.reason || t("这个文件是原件或工作区配置，不能覆盖。") : t("可以覆盖该文件、自动改名另存，或修改上面的导出路径后重试。")),
          h("div", { className: "button-row" },
            !conflict.protected && (overwriteArmed
              ? h(Button, { small: true, primary: true, onClick: () => write("overwrite") }, t("确认覆盖"))
              : h(Button, { small: true, onClick: () => setOverwriteArmed(true) }, t("覆盖"))),
            h(Button, { small: true, onClick: () => write("rename") }, t("自动改名另存")),
            h(Button, { small: true, quiet: true, onClick: () => { setConflict(null); setOverwriteArmed(false); } }, t("取消")))),
        issues.length > 0 && h("div", { className: "resource-row stack", role: "alert" }, h("strong", null, `${t("导出前需修复")} · ${issues.length} ${t("段")}`),
          ...issues.map(issue => h("div", { key: issue.segmentId, className: "button-row" }, h("span", null, `#${issue.index}${issue.unitId && String(issue.unitId) !== String(issue.index) ? ` · XLIFF ${issue.unitId}` : ""} · ${issue.reason}`), h(Button, { small: true, quiet: true, onClick: () => review(issue.segmentId) }, t("查看译段")))),
          h("div", { className: "button-row" }, issues.some(issue => !issue.accepted) && h(Button, { primary: true, small: true, busy: model.view.operations[repairKey]?.pending, disabled: busy, onClick: repair }, t("让 Agent 修复")), h(Button, { small: true, onClick: () => model.perform(`export-check:${id}`, token => model.loadRun(token, id)) }, t("重新核对"))),
          h(Feedback, { model, name: repairKey, t }), h(Feedback, { model, name: `export-check:${id}`, t })),
        h(Button, { primary: true, onClick: () => write(), busy: model.view.operations[key]?.pending, disabled: !canExport }, t("导出文件")),
        model.dirty() && h("p", { className: "muted" }, t("未保存译文不会用于检查或导出。")), h(Feedback, { model, name: key, retry: canExport ? () => write() : undefined, t }),
        !issues.length && model.view.operations[key]?.error && h("div", { className: "stack" }, h("div", { className: "button-row" }, h(Button, { small: true, disabled: busy, busy: model.view.operations[repairKey]?.pending, onClick: diagnose }, t("让 Agent 排查导出错误"))), h(Feedback, { model, name: repairKey, t })),
        receipt && h("div", { className: "notice", role: "status" }, h("strong", null, t("上次导出成功")), h("p", null, h("code", null, receipt.path)), h("span", { className: "muted" }, `${sizeText(receipt.bytes)} · ${timeText(receipt.at)}`)),
        ["mqxliff", "xliff"].includes(run.format) && h("div", { className: "stack" }, h("p", { className: "muted" }, t("导入 memoQ 并完成人工审校后，将双语终稿放回工作区，再关联到本批次。")), h(Button, { onClick: onFinal, quiet: true }, t("关联人工终稿"))));
    }
    function FinalReviewPanel({ model, run, t }) {
      const current = run.runnerOptions?.reviewFinal, id = run.batchId, key = `final:${id}`;
      const libraries = (model.workspace?.libraries || []).filter((item) => item.kind === "translation_memory" && item.role !== "working" && item.enabled !== false);
      const [path, setPath] = useState(current?.path || ""), [libraryId, setLibraryId] = useState(current?.libraryId || libraries.find((item) => item.role === "master")?.id || libraries[0]?.id || ""), [offset, setOffset] = useState(0);
      const report = model.view.sections[key] || current?.report, terms = (report?.termSurvey?.review?.terms || []).filter((item) => item.action === "pending_review");
      const link = () => model.linkReviewedFinal({ path: path.trim(), libraryId });
      if (!["mqxliff", "xliff"].includes(run.format)) return h(Empty, { title: "人工终稿使用 MQXLIFF / XLIFF", description: "从 memoQ 导出双语原文件建批，可用条目身份准确接回人工终稿。", t });
      const excluded = excludedReviewRows(report);
      return h("div", { className: "stack final-review" }, h("details", { className: "card stack", open: !current?.complete || excluded > 0 || undefined }, h("summary", { className: "section-heading" }, t(current?.complete && !excluded ? "更换或重新关联终稿" : "关联人工终稿"), h("span", { className: "badge" }, t(finalReviewStatus(current)))),
        h("p", { className: "muted" }, t("在 memoQ 完成人工审校后，关联本地双语终稿。整份终稿用于 TM，本批对应译段用于学习差异和术语更新。")),
        h("label", null, t("人工终稿相对路径"), h("input", { value: path, placeholder: "reviewed/story.mqxliff", onChange: (event) => setPath(event.target.value) })),
        h("label", null, t("终稿记忆库"), h("select", { value: libraryId, onChange: (event) => setLibraryId(event.target.value) }, ...libraries.map((library) => h("option", { key: library.id, value: library.id }, library.name)))),
        h(Button, { primary: true, onClick: link, disabled: !path.trim() || !libraryId || editingLocked(run) || model.dirty(), busy: model.view.operations[key]?.pending }, t("关联人工终稿")),
        model.dirty() && h("p", { className: "muted" }, t("请先保存或放弃当前译文草稿，再关联人工终稿")),
        h(Feedback, { model, name: key, retry: link, t })),
        report && h("section", { className: "card stack", "aria-label": t("终稿关联报告") }, h("h3", null, t("终稿关联报告")),
          h("div", { className: "metrics" }, ...[["TM 条目", report.memoriesWritten], ["学习轨迹", (report.trajectoriesLinked || 0) + (report.trajectoriesUpdated || 0) + (report.trajectoryAcceptedUnchanged || 0)], ["术语更新", report.termSurvey?.autoWritten], ["待核对术语", report.termSurvey?.pendingReview]].map(([label, value]) => h("span", { key: label }, h("strong", null, value || 0), t(label)))),
          h("p", { className: "muted" }, `${t("对齐原批次")} ${report.matched || 0} ${t("段")} · ${t("修改")} ${report.changed || 0} ${t("段")}`),
          h("p", { className: "muted" }, t("已记录的人工终稿可在学习中心生成项目风格候选。")),
          report.termSurvey?.warning && h("p", { className: "error", role: "alert" }, report.termSurvey.warning),
          ...(report.failures || []).map((item, index) => h("p", { className: "error", key: index, role: "alert" }, item.reason)),
          excluded > 0 && h("div", { className: "notice", role: "alert" }, h("p", null, t("请核对未采用条目的原文和条目 ID，保存修正后的终稿，再点“关联人工终稿”。")), h("details", null, h("summary", null, t("未采用的终稿条目"), " · ", excluded), ...(report.rejected.unmatched || []).concat(report.rejected.ambiguous || []).slice(0, 20).map((item, index) => h("p", { key: index }, item.source, " · ", item.reason)))),
          current?.hash && h("details", null, h("summary", null, t("文件版本")), h("p", null, h("code", null, current.path)), h("code", null, current.hash), h("p", { className: "muted" }, timeText(current.at)))),
        terms.length > 0 && h("section", { className: "card stack" }, h("h3", null, t("待核对术语")), h("p", { className: "muted" }, t("已有译法冲突或证据不足的条目集中保留，核对后再更新术语库。")), ...terms.slice(offset, offset + 20).map((item, index) => h("article", { className: "resource-row", key: index }, h("strong", null, `${item.source} → ${item.target}`), h("p", { className: "muted" }, item.reason))), h(Pager, { offset, total: terms.length, onChange: setOffset, t })), h(LearningEvidence, { model, t, batchId: id }));
    }
    function TaskHistory({ model, t }) {
      const [expanded, setExpanded] = useState(false), tasks = model.view.tasks;
      return h("details", { className: "card task-history", open: expanded, onToggle: (event) => setExpanded(event.currentTarget.open) }, h("summary", null, t("任务记录"), ` · ${tasks.length}`),
        expanded && (!tasks.length ? h(Empty, { title: "暂无任务记录", t }) : tasks.map((task, index) => h("article", { className: "task-record", key: `${task.type}:${task.id || task.batchId || index}` },
          h("div", { className: "task-status" }, h("span", { className: "badge" }, t(task.type === "batch" ? "翻译批次" : task.type === "background" ? "后台任务" : "独立审校")), h("span", { className: "muted" }, stateText(task.status || task.runState, t))),
          h("strong", null, task.title || task.filename || task.taskType || task.id), task.progress && h("progress", { max: 100, value: task.progress.percent || 0, "aria-label": task.title || task.id }),
          h("p", null, task.progress?.message || task.error || ""), h("p", { className: "muted" }, timeText(task.updatedAt || task.createdAt)),
          task.type === "batch" && h(Button, { small: true, onClick: () => model.select(task.batchId || task.id) }, t("打开批次")),
          task.type !== "batch" && task.payload?.batchId && h(Button, { small: true, onClick: () => model.select(task.payload.batchId) }, t("关联批次")),
          h("details", null, h("summary", null, t("任务 ID")), h("code", null, task.id || task.batchId))))));
    }
    function TaskView({ model, t }) {
      const run = model.displayRun(), view = model.view;
      const [panel, setPanel] = useState("overview"), [reportTab, setReportTab] = useState("aiQa"), [selectedSegment, setSelectedSegment] = useState("");
      const [reviewFilter, setReviewFilter] = useState("all");
      const reports = (tab = "aiQa") => { setReportTab(tab); setPanel("reports"); };
      const review = (id = "", filter = "all") => { setSelectedSegment(id); setReviewFilter(filter); setPanel("review"); };
      const notice = model.draftNotice();
      return h("div", { className: "stack task-view" }, h(PageHeading, { icon: "tasks", title: "翻译任务", description: "从全文语境到逐段润色，再完成整批检查与交付。", t }), h("label", { className: "card batch-picker" }, t("选择翻译批次"), h("select", { className: "task-selector", value: view.selectedId, onChange: (event) => model.select(event.target.value) }, h("option", { value: "", disabled: view.files.length > 0 }, t(view.files.length ? "选择翻译批次" : "暂无翻译批次")), ...view.files.map((file) => h("option", { key: file.batchId, value: file.batchId }, batchLabel(file, stateText(file.runState || file.status, t)))))),
        h(Feedback, { model, name: "task-list", retry: () => model.refresh(), t }), h(Feedback, { model, name: "task-load", retry: () => model.activate(view.selectedId), t }),
        view.newBatches.length > 0 && h("div", { className: "notice", role: "status" }, t("发现新批次"), ` · ${view.newBatches.length} `, h(Button, { small: true, quiet: true, onClick: () => model.select(view.newBatches[0]) }, t("查看新批次"))),
        notice === "switch" && h("section", { className: "notice", role: "alert" }, h("strong", null, t("有未保存的译文草稿")), h("p", null, t("切换批次前，保存或放弃当前草稿。")), h("div", { className: "button-row" }, h(Button, { primary: true, busy: view.operations.save?.pending, disabled: editingLocked(run), onClick: () => model.confirmSelection(true) }, t("保存并切换")), h(Button, { onClick: () => model.confirmSelection(false) }, t("放弃并切换")), h(Button, { quiet: true, onClick: () => model.cancelSelection() }, t("取消切换")))),
        notice === "draft" && h("div", { className: "notice", role: "status" }, t("有未保存的译文草稿"), h("p", { className: "muted" }, t("草稿保存在当前会话中，退出应用前请保存。"))),
        !run && !view.operations["task-load"]?.pending && h(Empty, { title: "从工作区开始", description: "指定原文、关联资源，然后开始第一批翻译。", artwork: true, t }),
        (!run || panel === "overview") && h(QuickBatch, { model, t }),
        run && h("section", { className: "stack", key: run.batchId }, h(SectionTabs, { label: "当前任务分区", value: panel, onChange: setPanel, t, items: [["overview", "任务概览", "overview"], ["context", "语境分析", "context"], ["review", "译文检查", "check"], ["reports", "质量与复查", "search"], ["export", "工作区导出", "export"], ["final", "终稿与学习", "learning"]] }),
          panel === "overview" ? h(TaskSummary, { model, run, t, review, reports, context: () => setPanel("context"), exportFile: () => setPanel("export") }) : panel === "context" ? h(ContextAnalysis, { model, run, t, review }) : panel === "review" ? h(ReviewPanel, { model, run, t, key: `${run.batchId}:${selectedSegment}:${reviewFilter}`, initialSelected: selectedSegment, initialFilter: reviewFilter, reports }) : panel === "reports" ? h(TaskReports, { model, run, t, key: `${run.batchId}:${reportTab}`, initial: reportTab, review }) : panel === "final" ? h(FinalReviewPanel, { model, run, t, key: run.batchId }) : h(ExportPanel, { model, run, t, review, key: run.batchId, onFinal: () => setPanel("final") })), h(TaskHistory, { model, t }));
    }
    function ResourcePreview({ model, preview, t, close }) {
      const key = `agent-read:${preview.purpose}:${preview.path}`;
      const compileKey = `agent-compile:${preview.purpose}:${preview.path}`, ready = preview.compilation?.status === "ready";
      const inspect = () => model.ask(`请使用 DSH 文件工具查阅工作区原文件 ${JSON.stringify(preview.path)}，用途为${resourceFields.find((item) => item.purpose === preview.purpose)?.label || preview.purpose}。直接查看原格式，不改动原件。请说明其中与翻译有关的内容。`, key);
      const refresh = () => model.loadSection("preview", (token) => model.request({ action: "file", path: preview.path, purpose: preview.purpose, register: false, projectId: token.view.projectId }, token));
      return h("section", { className: "preview stack" }, h("div", { className: "section-heading" }, h("h3", null, preview.filename || preview.path), h(Button, { quiet: true, small: true, onClick: close }, t("关闭"))),
        h("code", null, preview.path), h("p", { className: "muted" }, t(resourceFields.find((item) => item.purpose === preview.purpose)?.label || "资源"), " · ", sizeText(preview.size)),
        preview.compilation && h("div", { className: "stack" }, h("p", { className: "muted" }, t(ready ? (preview.compilation.method === "local" ? "已在本地编译" : "已编译，可用于翻译") : "待编译，可交给 Agent"), ready && ` · ${preview.purpose === "style-guide" ? `${preview.compilation.characters} ${t("字符")}` : `${preview.compilation.itemCount} ${t("条")}`}`), !ready && preview.compilation.reason && h("p", { className: "muted" }, preview.compilation.reason), !ready && h("div", { className: "button-row" }, h(Button, { onClick: () => model.compileResource(preview), busy: model.view.operations[compileKey]?.pending }, t("让 Agent 编译")), h(Button, { quiet: true, onClick: refresh }, t("刷新编译状态"))), h(Feedback, { model, name: compileKey, retry: () => model.compileResource(preview), t })),
        preview.compilation && h("p", { className: "muted" }, t("同库文件共用一份编译结果，选中更新会保留其他文件内容。")),
        preview.purpose === "style-guide" && h("p", { className: "muted" }, t("编译后的完整指南会随每组初译和校对一起发送。")),
        h(Button, { onClick: inspect, busy: model.view.operations[key]?.pending }, t("让 Agent 查看原文件")), h(Feedback, { model, name: key, retry: inspect, t }),
        h("details", null, h("summary", null, t("文件版本")), h("code", null, preview.hash ? `SHA-256 ${preview.hash}` : preview.version)));
    }
    function LegacyResources({ model, t }) {
      const [open, setOpen] = useState(false);
      const load = () => model.loadSection("legacy", async (token) => {
        const [styles, references] = await Promise.all([model.invoke(model.path("/api/style-profiles", {}, token), "GET", undefined, token), model.invoke(model.path("/api/references", { limit: 50 }, token), "GET", undefined, token)]);
        return { guides: (styles.userProfiles || []).filter((profile) => profile.projectId === token.view.projectId && String(profile.name || "").startsWith("风格指南 · ")), references: references.items || [] };
      });
      const data = model.view.sections.legacy;
      return h("details", { onToggle: (event) => { setOpen(event.currentTarget.open); if (event.currentTarget.open && !data) load(); } }, h("summary", null, t("项目旧指南与参考资料")), open && h(React.Fragment, null, h(Feedback, { model, name: "section:legacy", retry: load, t }),
        ...(data?.guides || []).map((profile) => h("section", { className: "resource-row", key: profile.id }, h("strong", null, profile.name), h("p", { className: "muted" }, t("旧版项目指南"), ` · v${profile.version || 1} · ${stateText(profile.status, t)}`), h("details", null, h("summary", null, t("指南全文")), h("div", { className: "preview-text" }, profile.instruction || "")))),
        ...(data?.references || []).map((reference) => h("section", { className: "resource-row", key: reference.id }, h("strong", null, reference.filename || reference.name || reference.title), h("p", null, reference.description || ""))), data && !data.guides.length && !data.references.length && h(Empty, { title: "暂无条目", t })));
    }
    function LocalFiles({ model, purpose, library, t }) {
      const [paths, setPaths] = useState({}), [folder, setFolder] = useState(""), [query, setQuery] = useState(""), [offset, setOffset] = useState(0);
      const [selected, setSelected] = useState(() => new Set());
      const [reviewReport, setReviewReport] = useState(null);
      const resource = resourceFields.find((item) => item.purpose === purpose), key = `resource:${purpose}:${library?.id || ""}`, unlinkKey = `unlink-resource:${purpose}:${library?.id || ""}`, config = model.workspace?.config || {}, preview = model.view.sections.preview;
      const files = linkedPaths(config, purpose, library?.id);
      const selectable = purpose !== "reference", selectedPaths = files.filter((path) => selected.has(path)), batchKey = `compile-selected:${purpose}:${library?.id || ""}`, busy = model.view.operations[batchKey]?.pending;
      const reviewTmFiles = purpose === "tm" ? files.filter((path) => /.(mqxliff|xliff)$/iu.test(path)) : [];
      const reviewTmKey = `review-tm-import:${library?.id || ""}`, reviewTmBusy = model.view.operations[reviewTmKey]?.pending;
      const reviewTmBody = (token, dryRun) => ({ action: "review-tm-import", projectId: token.view.projectId, libraryId: library?.id, paths: reviewTmFiles, dryRun });
      const previewReviewTm = () => model.perform(reviewTmKey, async (token) => {
        const report = await model.request(reviewTmBody(token, true), token);
        if (!model.valid(token)) return;
        setReviewReport({ ...report, dryRun: true });
        return `预演：${report.entries} 条已确认条目中 ${report.matched} 条可自动匹配`;
      });
      const confirmReviewTm = () => model.perform(reviewTmKey, async (token) => {
        const report = await model.request(reviewTmBody(token, false), token);
        if (!model.valid(token)) return;
        setReviewReport({ ...report, dryRun: false });
        await model.refresh();
        return `已导入主 TM ${report.written} 条；学习轨迹新增 ${report.linked} 条、更新 ${report.updated} 条`;
      });
      const renderReviewTmReport = () => h("section", { className: "card stack" },
        h("div", { className: "section-heading" }, h("h3", null, t("审校终稿导入")), h("span", { className: "badge" }, t(reviewReport.dryRun ? "预演" : "已导入"))),
        h("p", { className: "muted" }, t("按 memoQ 条目 ID 优先匹配学习轨迹；文件拆分或文件名不同不影响。")),
        h("div", { className: "gate-metrics" },
          h("div", null, h("strong", null, reviewReport.entries), h("span", null, t("已确认条目"))),
          h("div", null, h("strong", null, reviewReport.matched), h("span", null, t("可自动匹配"))),
          h("div", null, h("strong", null, reviewReport.ambiguous), h("span", null, t("歧义待确认"))),
          h("div", null, h("strong", null, reviewReport.unmatched), h("span", null, t("未匹配"))),
          h("div", null, h("strong", null, reviewReport.skippedUnconfirmed), h("span", null, t("跳过未审校")))),
        h("p", { className: "muted" }, `${t("按 context ID 匹配")} ${reviewReport.strong} ${t("条")} · ${t("按原文唯一匹配")} ${reviewReport.medium} ${t("条")} · ${t("已人工采纳且译文相同")} ${reviewReport.unchanged} ${t("条")}`),
        reviewReport.dryRun
          ? h("div", { className: "button-row" }, h(Button, { primary: true, disabled: !reviewReport.matched || reviewTmBusy, onClick: confirmReviewTm }, t("确认导入")), h(Button, { quiet: true, onClick: () => setReviewReport(null) }, t("取消")))
          : h("div", { className: "stack" },
              h("p", null, `${t("主 TM 已写入")} ${reviewReport.written} ${t("条")}；${t("学习轨迹新增")} ${reviewReport.linked} ${t("条")}、${t("更新")} ${reviewReport.updated} ${t("条")}、${t("未变化")} ${reviewReport.unchanged} ${t("条")}。`),
              reviewReport.failures?.length > 0 && h("p", { className: "muted" }, `${t("失败")} ${reviewReport.failures.length} ${t("条")}：${reviewReport.failures.slice(0, 3).map((item) => item.reason).join("；")}`),
              h("p", { className: "muted" }, t("可到学习中心生成候选。")),
              h("div", { className: "button-row" }, h(Button, { quiet: true, onClick: () => setReviewReport(null) }, t("关闭")))),
        (reviewReport.ambiguous > 0 || reviewReport.unmatched > 0) && h("p", { className: "muted" }, `${t("歧义/未匹配示例")}：${[...(reviewReport.ambiguousItems || []), ...(reviewReport.unmatchedItems || [])].slice(0, 3).map((item) => `${item.source}（${item.reason}）`).join("；")}`));
      const statusKey = `resource-status:${purpose}:${library?.id || ""}`;
      const statuses = useSection(model, statusKey, (token) => selectable && files.length ? model.request({ action: "workspace", actionType: "compilations", selection: files.map((path) => ({ path, purpose, ...(library ? { libraryId: library.id } : {}) })) }, token) : Promise.resolve({}), [model.workspace]);
      const catalogKey = `reference-catalog:${purpose}`;
      const catalogData = useSection(model, catalogKey, (token) => purpose === "reference"
        ? model.invoke(model.path("/api/references/catalog", { projectId: token.view.projectId }, token), "GET", undefined, token)
        : Promise.resolve({ items: [] }), [purpose, model.workspace]);
      const catalogMap = new Map((catalogData?.items || []).map((item) => [item.path, item]));
      const compilations = new Map((statuses?.groups || []).flatMap((group) => group.files.map((file) => [file.path, file])));
      const listed = preview?.purpose === purpose ? compilations.get(preview.path) : null;
      useEffect(() => {
        if (!listed || !preview || (preview.compilation?.status === listed.status && preview.hash === listed.hash)) return;
        model.loadSection("preview", token => model.request({ action: "file", path: preview.path, purpose, libraryId: library?.id, register: false, projectId: token.view.projectId }, token));
      }, [model, model.scopeKey, listed?.status, listed?.hash, preview?.path, preview?.compilation?.status, preview?.hash]);
      for (const failure of statuses?.failures || []) compilations.set(failure.path, { status: "error", error: failure.error });
      const statusError = model.view.operations[`section:${statusKey}`]?.error;
      if (statusError) for (const path of files) compilations.set(path, { status: "error", error: statusError });
      const listing = resourcePage(files, { folder, query, offset, ...(selectable ? { compilations } : {}) });
      const select = (values, checked) => { delete model.view.operations[batchKey]; setSelected((current) => { const next = new Set(current); for (const path of values) { if (checked) next.add(path); else next.delete(path); } return next; }); };
      const clearSelection = () => { delete model.view.operations[batchKey]; setSelected(new Set()); };
      const compileSelected = () => model.compileResources(selectedPaths.map((path) => ({ path, purpose, ...(library ? { libraryId: library.id } : {}) })), batchKey);
      const inspect = (path) => model.loadSection("preview", (token) => model.request({ action: "file", path, purpose, libraryId: library?.id, register: false, projectId: token.view.projectId }, token));
      const link = () => model.perform(key, async (token) => {
        const result = await model.request({ action: "file", path: paths[purpose]?.trim(), purpose, libraryId: library?.id, projectId: token.view.projectId }, token);
        token.view.sections.preview = result; delete token.view.operations[unlinkKey]; await model.refresh();
        if (!model.valid(token)) return;
        return "已关联工作区文件";
      });
      const unlink = (path) => model.perform(unlinkKey, async (token) => {
        const latest = await model.request({ action: "workspace" }, token);
        await model.request({ action: "workspace", actionType: "configure", resources: { [resource.field]: (latest.config[resource.field] || []).filter((item) => item !== path) } }, token);
        if (token.view.sections.preview?.path === path) delete token.view.sections.preview;
        delete token.view.operations[batchKey]; setSelected((current) => { const next = new Set(current); next.delete(path); return next; });
        delete token.view.operations[key];
        await model.refresh(); return "已解除关联，工作区原件保留";
      });
      const changeFolder = (value) => { setFolder(value); setOffset(0); delete model.view.sections.preview; model.emit(); };
      return h("div", { className: "stack" },
        h("details", { className: "card", open: !files.length || undefined }, h("summary", null, t("关联工作区文件")), h("div", { className: "quick-form" }, h("label", null, t("工作区相对路径"), h("input", { value: paths[purpose] || "", placeholder: resource.placeholder, onChange: (event) => setPaths({ ...paths, [purpose]: event.target.value }) })),
          h(Button, { primary: true, disabled: !paths[purpose]?.trim(), busy: model.view.operations[key]?.pending, onClick: link }, t("关联文件")), h(Feedback, { model, name: key, retry: link, t }))),
        h("section", { className: "card stack" }, h("div", { className: "section-heading" }, h("h3", null, t("关联本地文件")), h("span", { className: "muted" }, `${files.length} ${t("个文件")}`)),
          purpose === "reference" && h("div", { className: "button-row" }, h(Button, { small: true, quiet: true, onClick: () => model.ask("请用标准工具（read、bash 或已配置的 office skill）打开本工作区已关联的参考资料，逐份读原件后各写一句中文用途，再调用 POST /api/references/describe-workspace 保存（items 含 path、hash、summary、layout；只有明确写了换行或字数上限的资料 layout 才为 true）。", "reference-catalog") }, t("让 Agent 生成资料用途"))),
          h("p", { className: "muted" }, t(purpose === "reference" ? "参考资料只关联原件，翻译时由 Agent 按需直接查阅，不预解析或编译。" : "关联后先在本地编译。需要核对的文件会显示原因，可手动交给 Agent。")),
          h("input", { type: "search", value: query, placeholder: t("搜索文件名或路径"), "aria-label": t("搜索资源文件"), onChange: (event) => { setQuery(event.target.value); setOffset(0); } }),
          selectable && h("div", { className: "button-row" }, h(Button, { small: true, disabled: busy || !listing.paths.length, onClick: () => select(listing.paths, true) }, t("全选筛选结果")), h(Button, { small: true, disabled: busy || !selectedPaths.length, onClick: clearSelection }, t("清空选择")), h("span", { className: "muted" }, `${t("已选择")} ${selectedPaths.length} ${t("个文件")}`), h(Button, { primary: true, small: true, disabled: !selectedPaths.length, busy, onClick: compileSelected }, t("让 Agent 编译选中项"))),
          selectable && h(Feedback, { model, name: batchKey, retry: compileSelected, t }),
          purpose === "tm" && reviewTmFiles.length > 0 && h(React.Fragment, null,
            h("div", { className: "button-row" }, h(Button, { primary: true, small: true, disabled: reviewTmBusy, onClick: previewReviewTm }, t("导入审校终稿")), h("span", { className: "muted" }, `${reviewTmFiles.length} ${t("个审校文件")}`), h(Feedback, { model, name: reviewTmKey, retry: previewReviewTm, t })),
            reviewReport && renderReviewTmReport(),
          ),
          h("div", { className: "breadcrumbs" }, h(Button, { small: true, quiet: true, onClick: () => changeFolder("") }, t("全部文件")), folder && h(React.Fragment, null, h("span", { className: "muted" }, folder), h(Button, { small: true, quiet: true, onClick: () => changeFolder(folder.replace(/[^/]+\/$/u, "")) }, t("上一级")))),
          h("div", { className: "file-list" }, ...listing.items.map((entry) => h("div", { className: "file-row", key: entry.path, "data-selectable": selectable || undefined }, selectable && h("label", { className: "file-select" }, h("input", { type: "checkbox", "aria-label": `${t("选择")} ${entry.name}`, checked: entry.paths.every((path) => selected.has(path)), disabled: busy, ref: (input) => { if (input) input.indeterminate = entry.paths.some((path) => selected.has(path)) && !entry.paths.every((path) => selected.has(path)); }, onChange: (event) => select(entry.paths, event.target.checked) })), h("button", { type: "button", className: "file-title quiet", onClick: () => entry.folder ? changeFolder(entry.path) : inspect(entry.path) }, h(Glyph, { name: entry.folder ? "folder" : "tasks" }), h("span", null, entry.name), entry.folder && !selectable && h("span", { className: "badge" }, entry.count),
            entry.compilation && h("span", { className: "badge compilation-badge", "data-state": entry.compilation.status, title: entry.compilation.error || undefined }, t(entry.compilation.status === "ready" ? "已完成编译" : entry.compilation.status === "error" ? "状态检查失败" : entry.compilation.status === "checking" ? "检查中…" : entry.folder ? "有文件待编译" : "待编译"), entry.folder && ` ${entry.compilation.ready}/${entry.compilation.total}`)),
            !entry.folder && h(Button, { small: true, quiet: true, disabled: busy, onClick: () => unlink(entry.path), busy: model.view.operations[unlinkKey]?.pending }, t("解除关联")), purpose === "reference" && catalogMap.get(entry.path) && h("p", { className: "file-summary muted" }, catalogMap.get(entry.path).summary, catalogMap.get(entry.path).layout ? h("span", { className: "badge" }, " 换行/字数规格") : null))), !listing.total && h(Empty, { title: "尚未关联文件", t })),
          h(Pager, { offset: listing.offset, total: listing.total, onChange: setOffset, t })),
        h(Feedback, { model, name: "section:preview", t }), h(Feedback, { model, name: unlinkKey, t }), preview?.purpose === purpose && files.includes(preview.path) && h(ResourcePreview, { model, preview, t, close: () => { delete model.view.sections.preview; model.emit(); } }));
    }
    function LibraryAssets({ model, purpose, t }) {
      const kind = purpose === "tm" ? "tm" : "term", priorityKey = `library-priority:${purpose}`;
      const [mode, setMode] = useState("files"), [libraryId, setLibraryId] = useState(""), [sourceFile, setSourceFile] = useState(null), [input, setInput] = useState(""), [search, setSearch] = useState(""), [offset, setOffset] = useState(0), [name, setName] = useState(""), [role, setRole] = useState("reference");
      const loadLibraries = (token) => model.invoke(model.path(`/api/projects/${encodeURIComponent(token.view.projectId)}/libraries`, { withStats: 1 }, token), "GET", undefined, token);
      const catalog = useSection(model, "asset-libraries", loadLibraries) || {};
      const libraries = (catalog.libraries || []).filter((item) => item.kind === (kind === "term" ? "term_base" : "translation_memory"));
      const library = libraries.find((item) => item.id === libraryId), filesMode = kind === "tm" && libraryId && libraryId !== "all" && sourceFile === null;
      const section = `assets:${kind}:${libraryId}:${sourceFile}:${search}:${offset}`;
      const load = (token) => libraryId && mode === "entries" ? model.invoke(model.path(filesMode ? "/api/library-files" : "/api/library-entries", { kind, libraryId: libraryId === "all" ? "" : libraryId, search, offset, limit: 20, ...(sourceFile === null ? {} : { sourceFile }) }, token), "GET", undefined, token) : Promise.resolve({});
      const data = useSection(model, section, load, [kind, libraryId, sourceFile, search, offset, mode]) || {};
      const open = (id, file = null) => { setLibraryId(id); setSourceFile(file); setMode(id === "all" || file !== null || kind === "term" ? "entries" : "files"); setOffset(0); setInput(""); setSearch(""); };
      const create = () => model.perform("library-create", async (token) => {
        const result = await model.invoke(`/api/projects/${encodeURIComponent(token.view.projectId)}/libraries`, "POST", { name: name.trim(), kind: kind === "term" ? "term_base" : "translation_memory", role: kind === "term" ? "reference" : role }, token);
        setName(""); await model.loadSection("asset-libraries", loadLibraries); await model.refresh(); open(result.library.id); return "已创建资源库";
      });
      const enable = (item) => model.perform(`library-enable:${item.id}`, async (token) => {
        await model.invoke(`/api/projects/${encodeURIComponent(token.view.projectId)}/libraries/${encodeURIComponent(item.id)}`, "PATCH", { enabled: item.enabled === false }, token);
        await model.loadSection("asset-libraries", loadLibraries); await model.refresh();
      });
      const move = (item, direction) => model.perform(priorityKey, async (token) => {
        const latest = await loadLibraries(token);
        const changes = libraryPriorityChanges((latest.libraries || []).filter((entry) => entry.kind === item.kind), item.id, direction);
        try {
          for (const change of changes) await model.invoke(`/api/projects/${encodeURIComponent(token.view.projectId)}/libraries/${encodeURIComponent(change.id)}`, "PATCH", { priority: change.priority }, token);
        } finally { await model.loadSection("asset-libraries", loadLibraries); await model.refresh(); }
        return "已调整库优先级";
      });
      const rows = filesMode ? data.files || [] : data.items || [];
      return h("div", { className: "stack" },
        h(Feedback, { model, name: "section:asset-libraries", retry: () => model.loadSection("asset-libraries", loadLibraries), t }),
        !libraryId ? h(React.Fragment, null, h("section", { className: "card stack" }, h("div", { className: "section-heading" }, h("h3", null, t(kind === "term" ? "术语库" : "记忆库 TM")), h("span", { className: "muted" }, `${libraries.length} ${t("个库")}`)),
          h("p", { className: "muted" }, t("库内关联原文件，由 Agent 查阅；优先级数字越小越优先，使用 ↑ ↓ 调整。")),
          h("div", { className: "library-list" }, h("div", { className: "library-row" }, h("div", null, h("strong", null, t("全部库（合并视图）")), h("p", { className: "muted" }, `${libraries.reduce((sum, item) => sum + (Number(item.entryCount) || 0), 0)} ${t("条")}`)), h(Button, { small: true, onClick: () => open("all") }, t("打开"))),
            ...libraries.map((item, index) => h("div", { className: "library-row", key: item.id }, h("label", { className: "library-toggle" }, h("input", { type: "checkbox", checked: item.enabled !== false, disabled: model.view.operations[`library-enable:${item.id}`]?.pending, "aria-label": `${t("启用")} ${item.name}`, onChange: () => enable(item) }), h("span", { className: "badge" }, t(item.role === "master" ? "主 TM" : item.role === "working" ? "工作 TM" : kind === "term" ? "术语库" : "参考 TM"))),
              h("div", { className: "library-title" }, h("strong", null, item.name), h("p", { className: "muted" }, `${item.entryCount || 0} ${t("条")} · ${linkedPaths(model.workspace?.config || {}, purpose, item.id).length} ${t("个关联文件")} · ${t("优先级")} ${item.priority || 1}`, kind === "tm" ? ` · ${item.fileCount || 0} ${t("个文件")}` : "")), h("div", { className: "library-actions" }, h(Button, { small: true, disabled: index === 0 || model.view.operations[priorityKey]?.pending, "aria-label": `${t("上移")} ${item.name}`, title: t("提高优先级"), onClick: () => move(item, -1) }, "↑"), h(Button, { small: true, disabled: index === libraries.length - 1 || model.view.operations[priorityKey]?.pending, "aria-label": `${t("下移")} ${item.name}`, title: t("降低优先级"), onClick: () => move(item, 1) }, "↓"), h(Button, { small: true, onClick: () => open(item.id) }, t("打开"))), h(Feedback, { model, name: `library-enable:${item.id}`, t }))))),
          h("details", { className: "card" }, h("summary", null, t("新增库并关联文件")), h("div", { className: "quick-form" }, h("label", null, t("库名称"), h("input", { value: name, onChange: (event) => setName(event.target.value) })), kind === "tm" && h("label", null, t("库用途"), h("select", { value: role, onChange: (event) => setRole(event.target.value) }, ...[["master", "主 TM"], ["working", "工作 TM"], ["reference", "参考 TM"]].map(([value, label]) => h("option", { key: value, value }, t(label))))), h(Button, { disabled: !name.trim(), busy: model.view.operations["library-create"]?.pending, onClick: create }, t("创建库")), h(Feedback, { model, name: "library-create", retry: create, t }))))
          : h("section", { className: "card stack" }, h("div", { className: "breadcrumbs" }, h(Button, { small: true, quiet: true, onClick: () => open("") }, t("全部库")), h("span", null, " / "), h(Button, { small: true, quiet: true, onClick: () => open(libraryId) }, library?.name || t("全部库（合并视图）")), sourceFile !== null && h("span", { className: "muted" }, " / ", sourceFile === "__none__" ? t("未标注来源") : sourceFile)),
            libraryId !== "all" && h("div", { className: "type-tabs" }, ...[["files", "关联文件"], ["entries", "已有条目"]].map(([value, label]) => h("button", { type: "button", key: value, "aria-pressed": mode === value, onClick: () => { setMode(value); setSourceFile(null); setOffset(0); setInput(""); setSearch(""); } }, t(label)))),
            mode === "files" && library ? h(LocalFiles, { model, purpose, library, t, key: libraryId }) : h(React.Fragment, null,
            h("form", { className: "button-row", onSubmit: (event) => { event.preventDefault(); setSearch(input); setOffset(0); if (search === input) model.loadSection(section, load); } }, h("input", { type: "search", value: input, placeholder: t(filesMode ? "搜索来源文件" : "搜索资产"), "aria-label": t(filesMode ? "搜索来源文件" : "搜索资产"), onChange: (event) => setInput(event.target.value) }), h(Button, { onClick: () => { setSearch(input); setOffset(0); if (search === input) model.loadSection(section, load); } }, t("搜索"))),
            h(Feedback, { model, name: `section:${section}`, retry: () => model.loadSection(section, load), t }),
            h("div", null, ...rows.map((item, index) => filesMode ? h("article", { className: "library-row", key: item.sourceFile || index }, h("div", { className: "library-title" }, h("strong", null, item.sourceFile || t("未标注来源")), h("p", { className: "muted" }, `${item.entryCount || item.count || 0} ${t("条")} · ${item.learning?.humanReviewed || 0} ${t("条已审校轨迹")}`), item.batch && h("p", { className: "muted" }, `${t("翻译进度")} ${item.batch.completedSegments || 0} / ${item.batch.totalSegments || 0}`)), h(Button, { small: true, onClick: () => open(libraryId, item.sourceFile || "__none__") }, t("查看条目")))
              : h("article", { className: "asset-row", key: item.id || index }, h("div", null, h("span", { className: "muted" }, t("原文")), h("p", null, item.source || item.name || "")), h("div", null, h("span", { className: "muted" }, t("译文")), h("p", null, item.target || item.translation || "")), h("span", { className: "badge" }, t(({ human_approved: "人工确认", machine_verified: "机器译文", approved: "已批准", draft: "草稿" })[item.qualityStatus || item.status] || item.qualityStatus || item.status || "")))), !rows.length && !model.view.operations[`section:${section}`]?.pending && h(Empty, { title: filesMode ? "此库暂无来源文件" : "暂无正式资产", t })),
            h(Pager, { offset, total: data.total || 0, onChange: setOffset, t }))), !libraryId && h(Feedback, { model, name: priorityKey, t }));
    }
    function AssetsView({ model, t }) {
      const [purpose, setPurpose] = useState("terms");
      const resources = resourceSelection(model.workspace?.config, model.workspace?.libraries), hasResources = ["terms", "translationMemories", "styleGuides"].some((field) => resources[field]?.length);
      // 库条目数是"有没有内容"最直接的信号：分类页不再只显示关联文件数。
      const loadLibraries = (token) => model.invoke(model.path(`/api/projects/${encodeURIComponent(token.view.projectId)}/libraries`, { withStats: 1 }, token), "GET", undefined, token);
      const catalog = useSection(model, "asset-libraries", loadLibraries) || {};
      const countEntries = (kind) => (catalog.libraries || []).filter((item) => item.kind === kind).reduce((sum, item) => sum + (Number(item.entryCount) || 0), 0);
      return h("div", { className: "stack assets-view" }, h(PageHeading, { icon: "assets", title: "项目资产", description: "按库关联本地原文件，统一管理任务所用的术语、记忆、指南和资料。", t }),
        h("section", { className: "card resource-compile" }, h("span", { className: "surface-icon" }, h(Glyph, { name: "refresh", size: 20 })), h("div", { className: "compile-copy" }, h("h3", null, t("资源编译")), h("p", { className: "muted" }, t("只编译新增或变化的文件，按库合并并去重。"))), h(Button, { primary: true, disabled: !hasResources, busy: model.view.operations["compile-all-resources"]?.pending, onClick: () => model.compileResources() }, t("让 Agent 编译全部待处理项")), h(Feedback, { model, name: "compile-all-resources", retry: () => model.compileResources(), t })),
        h(SectionTabs, { label: "资产分类", value: purpose, onChange: setPurpose, t, items: [["terms", "术语库", "terms", `${countEntries("term_base")} ${t("条")} · ${resources.terms.length} ${t("个关联文件")}`], ["tm", "记忆库 TM", "assets", `${countEntries("translation_memory")} ${t("条")} · ${resources.translationMemories.length} ${t("个关联文件")}`], ["style-guide", "风格指南", "context", `${resources.styleGuides.length} ${t("个关联文件")}`], ["reference", "参考资料", "resources", `${resources.references.length} ${t("个关联文件")}`]] }),
        ["terms", "tm"].includes(purpose) ? h(LibraryAssets, { model, purpose, t, key: purpose }) : h(React.Fragment, null, h(LocalFiles, { model, purpose, t, key: purpose }), h(LegacyResources, { model, t })));
    }
    function StandaloneQa({ model, t }) {
      const [source, setSource] = useState(""), [target, setTarget] = useState("");
      const withResources = Object.values(resourceSelection(model.workspace?.config, model.workspace?.libraries)).some((paths) => paths.length);
      const agentInspect = () => model.ask(`请用当前工作区已关联的资源执行 Kami 独立审校，并在主会话中说明问题。术语和 TM 使用已编译结果；风格指南使用当前版本的完整编译正文，尚未编译的指南必须查阅原件。参考资料按需查阅。原文：${JSON.stringify(source)}；译文：${JSON.stringify(target)}。`, "agent-qa");
      const inspect = () => model.perform("standalone-qa", async (token) => { token.view.sections.standaloneQa = await model.invoke("/api/auto-qa", "POST", scopeArgs(model, token, { source, translation: target }), token); });
      return h("div", { className: "stack standalone-view" }, h(PageHeading, { icon: "check", title: "独立审校", description: "结合当前工作区最新资源，核对原文与译文。", t }),
        h("div", { className: "pairs qa-inputs" }, h("label", { className: "card" }, h("span", { className: "input-heading" }, h(Glyph, { name: "context" }), t("原文")), h("textarea", { value: source, onChange: (event) => setSource(event.target.value) })), h("label", { className: "card" }, h("span", { className: "input-heading" }, h(Glyph, { name: "check" }), t("译文")), h("textarea", { value: target, onChange: (event) => setTarget(event.target.value) }))),
        h("div", null, h(Button, { primary: true, disabled: !source.trim() || !target.trim(), busy: model.view.operations[withResources ? "agent-qa" : "standalone-qa"]?.pending, onClick: withResources ? agentInspect : inspect }, t(withResources ? "交给 Agent 审校" : "运行 QA")), h(Feedback, { model, name: "standalone-qa", retry: inspect, t }), h(Feedback, { model, name: "agent-qa", t })), h(QaReport, { report: model.view.sections.standaloneQa, t }));
    }
    function FileChips({ files = [], missing = 0, t }) {
      if (!files.length && !missing) return null;
      // 候选传的是文件路径字符串，风格规范传的是 { name, count }：两种都按名字展示。
      const fileInfo = (file) => typeof file === "string" ? { name: file } : { name: String(file?.name || ""), count: Number(file?.count) || 0 };
      return h("div", { className: "learning-files" },
        ...files.slice(0, 8).map((file) => { const info = fileInfo(file); return h("span", { className: "file-chip", key: info.name, title: info.name }, info.count ? `${fileLabel(info.name)} · ${info.count}` : fileLabel(info.name)); }),
        files.length > 8 && h("span", { className: "file-chip muted" }, `+${files.length - 8}`),
        !files.length && missing > 0 && h("span", { className: "file-chip muted" }, `${t("来源未记录")} · ${missing} ${t("条证据")}`));
    }
    function LearningEvidence({ model, t, batchId = "" }) {
      const [open, setOpen] = useState(false), [offset, setOffset] = useState(0), [search, setSearch] = useState("");
      const key = `learning-evidence:${batchId}`, load = (token) => open ? model.invoke(model.path("/api/learning/evidence", { contentType: "all", domain: "all", batchId, offset, limit: 20, search }, token), "GET", undefined, token) : Promise.resolve(null);
      const data = useSection(model, key, load, [open, offset, search, batchId]);
      return h("details", { className: "card", open, onToggle: (event) => setOpen(event.currentTarget.open) }, h("summary", null, t("学习轨迹与修改记录")), open && h("div", { className: "stack" },
        h("input", { type: "search", value: search, placeholder: t("搜索原文、译文或来源"), "aria-label": t("搜索学习证据"), onChange: (event) => { setSearch(event.target.value); setOffset(0); } }),
        h(Feedback, { model, name: `section:${key}`, retry: () => model.loadSection(key, load), t }),
        ...[...(data?.items || [])].sort((left, right) => String(right.updatedAt || "").localeCompare(String(left.updatedAt || ""))).map((item) => h("article", { className: "resource-row stack", key: item.id }, h("span", { className: "badge" }, t(item.humanDecision?.accepted ? "人工确认" : "机器译文")), h("p", { className: "muted" }, `${item.sourceFile || t("未标注来源")} · ${timeText(item.updatedAt)}`), h("p", { className: "source-text" }, item.source),
          h("div", { className: "pairs" }, h("div", null, h("strong", null, t("机器稿")), h("p", { className: "source-text" }, item.humanDecision?.machineTranslation || (!item.humanDecision?.accepted ? item.finalTranslation : "") || item.initialTranslation || t("未记录"))), h("div", null, h("strong", null, t("人工终稿")), h("p", { className: "source-text" }, item.humanDecision?.accepted ? item.humanDecision.finalTranslation || item.finalTranslation : t("尚未关联")))),
          item.humanDecision?.previousFinalTranslation && h("p", null, t("上一版人工终稿"), " · ", item.humanDecision.previousFinalTranslation),
          h("details", null, h("summary", null, t("变更与依据")), h("p", { className: "muted" }, timeText(item.updatedAt)), item.attribution?.reportZh && h("div", { className: "preview-text" }, item.attribution.reportZh), ...(item.events || []).map((event, index) => h("p", { className: "muted", key: index }, [timeText(event.at || event.createdAt), event.message || event.reason || event.type].filter(Boolean).join(" · "))), h("code", null, item.id)))),
        data && !data.items?.length && h(Empty, { title: "暂无条目", t }), h(Pager, { offset, total: data?.total || 0, onChange: setOffset, t })));
    }
    function LearningView({ model, t }) {
      const [step, setStep] = useState("champion"), [selected, setSelected] = useState(""), [offset, setOffset] = useState(0), [styleOffset, setStyleOffset] = useState(0), [generateJob, setGenerateJob] = useState(null);
      const load = async (token) => { const [learning, styles] = await Promise.all([model.invoke(model.path("/api/learning", { contentType: "general", domain: "general" }, token), "GET", undefined, token), model.invoke(model.path("/api/style-profiles", {}, token), "GET", undefined, token)]); return { ...learning, styleProfiles: styles.styleProfiles || [] }; };
      const data = useSection(model, "learning", load) || {}, candidates = data.candidates || [], candidate = candidates.find((item) => item.id === selected) || candidates[0], candidateId = candidate?.id || "";
      const champion = data.champion || data.champions?.[0], scope = { contentType: candidate?.contentType || "general", domain: candidate?.domain || "general" };
      const skillById = new Map([...(data.skills || []), champion, ...candidates].filter(Boolean).map((item) => [item.id, item]));
      const gateKey = `learning-gate:${candidateId}`, loadGate = (token) => model.invoke(model.path("/api/quality/gate", { ...scope, ...(candidateId ? { skillId: candidateId } : {}) }, token), "GET", undefined, token);
      const gate = useSection(model, gateKey, loadGate, [candidateId]);
      const evaluation = (data.evaluations || []).find((item) => item.challengerSkillId === candidateId);
      const automation = data.automation, automaticJob = (data.evaluationJobs || []).find((item) => item.jobId === automation?.jobId);
      const automationLabels = { waiting: "等待样本", proposing: "准备候选", revising: "正在修订候选", evaluating: "自动评测中", gating: "自动门禁中", blocked: "需要处理", ready: "等待确认启用" };
      const automaticStep = automation?.candidateId === candidateId ? automation.status : "";
      // 下一步会做什么：用户不用猜自动学习停在哪儿、接下来等什么。
      const automationNext = !automation ? "" : automation.status === "blocked"
        ? (automation.canContinue ? (automation.continueMode === "gate" ? "可点「继续门禁修订」再自动重试" : "可点「继续修订一版」再自动重试") : "需要人工处理后再继续")
        : ({ waiting: "补齐人工终稿后自动评测", proposing: "自动生成候选策略", revising: "生成修订稿后自动复评", evaluating: "评测完成后自动检查门禁", gating: "门禁完成后自动判断", ready: "等待你确认启用" })[automation.status];
      const evaluationKey = `evaluate-learning:${candidateId}`, gateActionKey = `run-gate:${candidateId}`, activationKey = `activate-learning:${candidateId}`;
      const canPromote = promotionReady(evaluation, gate, candidateId) && candidate?.parentId === champion?.id && evaluation?.championSkillId === champion?.id;
      const statuses = { promote: "评测通过", needs_review: "需要复核", reject: "未通过", pass: "已通过", block: "已阻断", insufficient: "证据不足", inconsistent: "评测无效", not_run: "尚未运行" };
      const generateRunning = ["queued", "running"].includes(generateJob?.status);
      const generateFailed = generateJob?.status === "failed";
      const autoProposing = automation?.status === "proposing";
      const candidatesRunning = generateRunning || autoProposing;
      const candidateEvaluationJob = (data.evaluationJobs || []).find((item) => item.challengerId === candidateId);
      const runningEvaluationJob = [candidateEvaluationJob, automaticJob].find((item) => item && ["queued", "running"].includes(item.status));
      const evaluationRunning = Boolean(runningEvaluationJob) || automation?.status === "evaluating";
      const evaluationProgress = runningEvaluationJob?.progress || null;
      const gateRunning = automation?.status === "gating";
      const stages = [
        { id: "champion", label: "生效版本", hint: champion ? `v${champion.version || 1}` : "暂无记录", state: champion ? "done" : "waiting" },
        { id: "candidates", label: "候选", hint: generateRunning ? (generateJob.stage === "screening" ? "快筛候选中" : "生成候选中") : autoProposing ? "自动生成候选中" : generateFailed ? "生成失败" : candidates.length ? `${candidates.length} 个候选` : "暂无候选", state: candidatesRunning ? "running" : generateFailed ? "failed" : candidates.length ? "done" : "waiting" },
        { id: "evaluation", label: "评测", hint: evaluationRunning ? `进行中 ${evaluationProgress?.completed ?? 0}/${evaluationProgress?.requested ?? evaluationProgress?.total ?? "?"}` : evaluation ? (statuses[evaluation.decision] || "已评测") : candidates.length ? "待评测" : "先生成候选", state: evaluationRunning ? "running" : evaluation ? "done" : "waiting" },
        { id: "gate", label: "门禁", hint: gateRunning ? "门禁运行中" : gate?.status ? (statuses[gate.status] || "已运行") : "尚未运行", state: gateRunning ? "running" : gate?.status === "pass" ? "done" : gate?.status && gate.status !== "not_run" ? "failed" : "waiting" },
        { id: "activate", label: "启用", hint: canPromote ? "可以启用" : "等待检查", state: canPromote ? "ready" : "waiting" }
      ];
      const currentStage = stages.find((item) => item.state === "running") || stages.find((item) => item.id === step) || stages[0];
      const stageStateLabels = { running: "进行中", done: "已完成", failed: "失败", ready: "可启用", waiting: "待处理" };
      useEffect(() => {
        if (currentStage.state !== "running") return;
        setStep(currentStage.id);
      }, [currentStage.id, currentStage.state]);
      const evaluationPercent = evaluationProgress?.requested ? Math.min(100, Math.round(((evaluationProgress.completed || 0) / evaluationProgress.requested) * 100)) : null;
      const operation = (key, path, body = {}) => model.perform(key, async (token) => {
        const value = await model.invoke(path, "POST", scopeArgs(model, token, { ...scope, ...body }), token);
        if (value.skill?.id && key === "generate") { setSelected(value.skill.id); setStep("candidates"); }
        await model.loadSection("learning", load); await model.loadSection(gateKey, loadGate);
        return key.startsWith("activate-learning:") ? "已激活" : value.evaluation ? "评测结果已保存" : value.message || (value.jobId || value.backgroundTaskId ? "后台任务已提交，可在任务记录中查看进度。" : "已完成");
      });
      // 多方向生成 + 快筛要跑几分钟，提交后台任务后轮询进度；完成时自动刷新候选。
      const startGenerate = () => model.perform("generate", async (token) => {
        const started = await model.invoke("/api/learning/skills/generate", "POST", scopeArgs(model, token, scope), token);
        if (started?.job?.id) { setGenerateJob(started.job); return started.message || "已开始生成候选（多方向 + 快筛）"; }
        return "已提交生成任务";
      });
      useEffect(() => {
        if (!model.visible) return;
        const timer = setInterval(async () => {
          if (!model.view.operations["section:learning"]?.pending) model.loadSection("learning", load);
          if (!model.view.operations[`section:${gateKey}`]?.pending) model.loadSection(gateKey, loadGate);
          if (!generateJob?.id || ["completed", "failed"].includes(generateJob.status)) return;
          try {
            const response = await model.invoke(`/api/learning/skills/generate-jobs/${encodeURIComponent(generateJob.id)}`, "GET", undefined);
            const job = response?.job;
            if (!job?.id) return;
            setGenerateJob(job);
            if (job.status === "completed") {
              if (job.result?.skillId) { setSelected(job.result.skillId); setStep("candidates"); }
              await model.loadSection("learning", load);
            }
          } catch { /* 保持当前状态，下个轮询周期重试 */ }
        }, 5000);
        return () => clearInterval(timer);
      }, [model, model.visible, model.scopeKey, candidateId, generateJob?.id, generateJob?.status]);
      const removeCandidate = (item) => {
        if (typeof window !== "undefined" && !window.confirm(`删除候选 v${item.version}？删除后不可恢复。`)) return Promise.resolve({ ok: false });
        return model.perform("delete-candidate", async (token) => {
          await model.invoke(`/api/learning/skills/${encodeURIComponent(item.id)}`, "DELETE", undefined, token);
          if (selected === item.id) setSelected("");
          await model.loadSection("learning", load);
          return "候选已删除";
        });
      };
      const previewGold = () => model.loadSection("gold-preview", (token) => model.invoke("/api/quality/gold-sets/from-trajectories", "POST", scopeArgs(model, token, scope), token));
      const gold = model.view.sections["gold-preview"];
      return h("div", { className: "stack learning-view" }, h(PageHeading, { icon: "learning", title: "学习中心", description: "按当前项目积累人工终稿；候选通过评测和门禁后，由你启用。", t }),
        automation && h("section", { className: "card stack automation-card", "aria-label": t("自动学习状态"), "data-status": automation.status }, h("div", { className: "section-heading" }, h("h3", null, t("自动学习")), h("span", { className: "badge" }, t(automationLabels[automation.status] || "等待样本"))),
          h("p", null, automation.message), automationNext && h("p", { className: "muted" }, `${t("下一步")}：${automationNext}`), h("div", { className: "automation-stage" }, h("span", { className: "step-state", "data-state": currentStage.state }, t(stageStateLabels[currentStage.state])), h("span", null, `${t("当前步骤")}：${t(currentStage.label)} · ${currentStage.hint}`)), evaluationRunning && h("div", { className: "progress-bar", "data-indeterminate": evaluationPercent === null }, h("span", { style: evaluationPercent === null ? undefined : { width: `${evaluationPercent}%` } })),
          automaticJob && h("p", { className: "muted" }, `${automaticJob.progress.completed} / ${automaticJob.progress.requested} `, t("个配对样本"), automaticJob.automaticRetryCount > 0 && ` · ${t("失败样本已自动重试")} ${automaticJob.automaticRetryCount}`),
          automation.revisionRound > 0 && h("span", { className: "muted" }, t("修订轮次"), " · ", automation.revisionRound),
          h("div", { className: "automation-meta" },
            automation.updatedAt && h("span", null, `${t("更新于")} ${timeText(automation.updatedAt)}`),
            Number(automation.gateRound) > 0 && h("span", null, `${t("门禁修订")} ${automation.gateRound} / ${automation.gateRevisionLimit ?? 5}`),
            automation.assets?.goldSetVersions?.length > 0 && h("span", null, `Gold ${automation.assets.goldSetVersions.join("、")}`),
            automation.assets?.regressionSuiteVersions?.length > 0 && h("span", null, `${t("回归集")} ${automation.assets.regressionSuiteVersions.join("、")}`),
            automation.assets?.goldSampleCount != null && h("span", null, `${automation.assets.goldSampleCount} Gold · ${automation.assets.regressionCaseCount} ${t("回归案例")}`),
            automation.assets?.syncedAt && h("span", null, `${t("资产同步")} ${timeText(automation.assets.syncedAt)}`)),
          h("div", { className: "button-row" }, automation.candidateId && h(Button, { small: true, onClick: () => { setSelected(automation.candidateId); setStep(automation.status === "ready" ? "activate" : "evaluation"); } }, t("查看候选进度")),
            automation.canContinue && h(Button, { small: true, primary: true, busy: model.view.operations["continue-revision"]?.pending, onClick: () => operation("continue-revision", "/api/learning/continue-revision", { candidateId: automation.candidateId, jobId: automation.jobId }) }, t(automation.continueMode === "gate" ? "继续门禁修订" : "继续修订一版")),
            automation.status === "blocked" && automaticJob?.progress?.failed > 0 && h(Button, { small: true, busy: model.view.operations["retry-evaluation"]?.pending, onClick: () => operation("retry-evaluation", `/api/learning/evaluation-jobs/${encodeURIComponent(automaticJob.jobId)}/retry-failed`) }, t("重试失败样本"))),
          h(Feedback, { model, name: "continue-revision", t }), h(Feedback, { model, name: "retry-evaluation", t }),
          automation.history?.length > 0 && h("details", { className: "card automation-history" }, h("summary", null, `${t("自动学习记录")} · ${automation.history.length}`),
            h("div", { className: "automation-history" }, ...[...automation.history].reverse().map((entry, index) => h("article", { key: index }, h("span", { className: "muted" }, timeText(entry.at)), h("div", { className: "stack" }, h("span", { className: "badge" }, t(automationLabels[entry.status] || entry.status)), h("p", null, entry.message))))))),
        h("div", { className: "learning-steps", "aria-label": t("学习流程") }, ...stages.map((stage, index) => h("button", { type: "button", key: stage.id, "aria-pressed": step === stage.id, "data-state": stage.state, onClick: () => setStep(stage.id) }, h("span", { className: "muted" }, String(index + 1).padStart(2, "0")), h("strong", null, t(stage.label)), h("span", { className: "step-hint" }, t(stage.hint)), h("span", { className: "step-state", "data-state": stage.state }, t(stageStateLabels[stage.state]))))),
        h(Feedback, { model, name: "section:learning", hidePending: Object.hasOwn(model.view.sections, "learning"), retry: () => model.loadSection("learning", load), t }),
        step === "champion" && h("section", { className: "card stack" }, h("div", { className: "section-heading" }, h("h3", null, t("当前生效版本")), champion && h("span", { className: "badge" }, `v${champion.version || 1}`)), champion ? h(React.Fragment, null, h("strong", null, skillLabel(champion, model.workspace?.project?.name || t("当前项目"), model.view.projectId)),
            h("div", { className: "learning-meta" }, h("span", { className: "badge" }, `v${champion.version || 1}`), h("span", null, `${t("更新于")} ${timeText(champion.updatedAt)}`), h("span", null, `${(champion.evidenceIds || []).length} ${t("条证据")}`)),
            h(FileChips, { files: champion.evidenceFiles, missing: champion.evidenceFilesMissing, t }),
            h("p", null, champion.description || ""), h("details", null, h("summary", null, t("策略内容")), h("div", { className: "preview-text" }, skillStrategyText(champion)))) : h(Empty, { title: "暂无条目", t }), h(Button, { onClick: () => setStep("candidates") }, t("查看候选"))),
        step === "candidates" && h("section", { className: "card stack" }, h("div", { className: "section-heading" }, h("h3", null, t("候选版本")), h(Button, { small: true, onClick: startGenerate, busy: model.view.operations.generate?.pending || ["queued", "running"].includes(generateJob?.status), disabled: ["queued", "running"].includes(generateJob?.status) }, t("生成候选策略"))),
          h(Feedback, { model, name: "generate", t }), h(Feedback, { model, name: "delete-candidate", t }),
          generateJob && h("div", { className: "progress-card", "data-state": generateJob.status }, h("p", { className: generateJob.status === "failed" ? "feedback error" : "muted", role: generateJob.status === "failed" ? "alert" : undefined }, generateJob.status === "failed" ? `候选生成失败：${generateJob.error?.message || "未知错误"}` : generateJob.status === "completed" ? (generateJob.result?.message || "候选已生成") : `${generateJob.message || "正在生成候选"}…`), generateRunning && h("div", { className: "progress-bar", "data-indeterminate": true }, h("span", null))), ...candidates.slice(offset, offset + 20).map((item) => h("article", { className: "candidate-row", key: item.id, "data-selected": candidateId === item.id }, h("div", { className: "section-heading" }, h("strong", null, skillLabel(item, model.workspace?.project?.name || t("当前项目"), model.view.projectId)), h(Button, { small: true, primary: candidateId === item.id, onClick: () => { setSelected(item.id); setStep("evaluation"); } }, t("选择候选")), h(Button, { small: true, quiet: true, busy: model.view.operations["delete-candidate"]?.pending, onClick: () => removeCandidate(item) }, t("删除候选"))),
            h("div", { className: "learning-meta" }, h("span", { className: "badge" }, `v${item.version || 1}`), h("span", null, `${t("生成于")} ${timeText(item.createdAt)}`),
              item.updatedAt && item.updatedAt !== item.createdAt && h("span", null, `${t("更新于")} ${timeText(item.updatedAt)}`),
              item.parentId && skillById.get(item.parentId) && h("span", null, `${t("基于")} v${skillById.get(item.parentId).version || 1}`),
              h("span", null, `${(item.evidenceIds || []).length} ${t("条证据")}`),
              item.metadata?.proposalDirection && h("span", null, `${t("方向")} ${item.metadata.proposalDirection.label}`),
              item.metadata?.screening?.directions?.length > 0 && h("span", null, `${t("快筛")} ${item.metadata.screening.directions.filter((entry) => entry.passed).length}/${item.metadata.screening.directions.length} ${t("个方向通过")}`),
              item.metadata?.screening?.focus?.cases && h("span", null, `${t("失败案例修复")} ${item.metadata.screening.focus.improved}/${item.metadata.screening.focus.cases}`),
              item.metadata?.evaluationRevision?.round && h("span", null, `${t("修订轮次")} ${item.metadata.evaluationRevision.round}`)),
            h(FileChips, { files: item.evidenceFiles, missing: item.evidenceFilesMissing, t }), h("p", null, item.description || ""), h("details", null, h("summary", null, t("变更内容")), h("div", { className: "preview-text" }, skillStrategyText(item, champion))))), !candidates.length && !candidatesRunning && h(Empty, { title: "暂无候选", description: "从人工确认的终稿生成候选，不会自动替换生效版本。", t }), h(Pager, { offset, total: candidates.length, onChange: setOffset, t })),
        ["evaluation", "gate", "activate"].includes(step) && h("div", { className: "candidate-picker" }, h("label", null, t("受测候选"), h("select", { value: candidateId, onChange: (event) => setSelected(event.target.value) }, !candidates.length && h("option", { value: "" }, t("先生成候选")), ...candidates.map((item) => h("option", { key: item.id, value: item.id }, skillLabel(item, model.workspace?.project?.name || t("当前项目"), model.view.projectId)))))),
        step === "evaluation" && h("section", { className: "card stack" }, h("h3", null, t("生效版本与候选评测")), h("p", { className: "muted" }, t("使用未参与候选学习的人工终稿做配对评测。")), evaluationRunning && h("div", { className: "progress-card" }, h("strong", null, evaluationProgress?.requested ? `${t("评测进行中")}：${evaluationProgress.completed ?? 0} / ${evaluationProgress.requested} ${t("个配对样本")}` : `${t("评测进行中")}：${t("正在准备样本或调用模型")}…`), h("div", { className: "progress-bar", "data-indeterminate": evaluationPercent === null }, h("span", { style: evaluationPercent === null ? undefined : { width: `${evaluationPercent}%` } })), evaluationProgress?.failed > 0 && h("span", { className: "error" }, `${t("失败样本")} ${evaluationProgress.failed}`)),
          h(Button, { disabled: !candidateId, busy: model.view.operations[evaluationKey]?.pending, onClick: () => operation(evaluationKey, `/api/learning/skills/${encodeURIComponent(candidateId)}/evaluate`) }, t("开始评测")), h(Feedback, { model, name: evaluationKey, t }),
          evaluation ? h(React.Fragment, null, h("span", { className: "badge" }, t(statuses[evaluation.decision] || evaluation.decision)), h("p", null, evaluation.report?.conclusion || evaluation.result?.conclusion || ""),
            (() => {
              const report = evaluation.result || evaluation.report || {};
              const rows = Array.isArray(report.metrics) && report.metrics.length ? report.metrics : [
                { key: "qaScore", label: "QA 分数", champion: evaluation.championMetrics?.qaScore, candidate: evaluation.challengerMetrics?.qaScore },
                { key: "hardErrors", label: "硬错误", champion: evaluation.championMetrics?.hardErrorCount, candidate: evaluation.challengerMetrics?.hardErrorCount },
                { key: "termAccuracy", label: "术语准确率", champion: evaluation.championMetrics?.mandatoryTermAccuracy, candidate: evaluation.challengerMetrics?.mandatoryTermAccuracy }
              ];
              const verdicts = { promote: "建议晋升", reject: "配对统计判定回退", inconclusive: "无法下结论（证据不足或噪声）", inconsistent: "评测无效（语料体不匹配）" };
              return h(React.Fragment, null,
                h("table", { className: "metric-table" }, h("thead", null, h("tr", null, h("th", null, t("指标")), h("th", null, t("生效版本")), h("th", null, t("候选")), h("th", null, t("配对统计")))),
                  h("tbody", null, ...rows.map((row) => h("tr", { key: row.key }, h("td", null, t(row.label)), h("td", null, Number.isFinite(row.champion) ? row.champion : "—"), h("td", null, Number.isFinite(row.candidate) ? row.candidate : "—"), h("td", null, row.interval || "—"))))),
                h("p", { className: "muted" }, `${t("统计判定")}：${t(verdicts[report.verdict] || report.verdict || "—")}${(report.reasons || []).length ? ` · ${report.reasons.join("；")}` : ""}`),
                report.stats?.cases && h("p", { className: "muted" }, `${t("配对统计")}：${report.stats.cases} ${t("组配对")}${report.stats.repetitions > 1 ? ` · ${t("每个样本 {n} 轮").replace("{n}", report.stats.repetitions)}` : ""}`),
                report.evaluationBasis && h("p", { className: "muted" }, report.evaluationBasis));
            })()) : !evaluationRunning && h(Empty, { title: "尚未评测", t }), h(Button, { quiet: true, onClick: () => setStep("gate") }, t("查看门禁"))),
        step === "gate" && h("section", { className: "card stack" }, h("div", { className: "section-heading" }, h("h3", null, t("固定 Gold Set 与失败回归")), h("span", { className: "badge" }, t(statuses[gate?.status] || "尚未运行"))), h(Feedback, { model, name: `section:${gateKey}`, hidePending: Object.hasOwn(model.view.sections, gateKey), retry: () => model.loadSection(gateKey, loadGate), t }),
          h("div", { className: "gate-metrics" }, h("div", null, h("strong", null, gate?.assets?.goldSampleCount || 0), h("span", null, t("启用 Gold 样本"))), h("div", null, h("strong", null, gate?.assets?.regressionCaseCount || 0), h("span", null, t("启用回归案例")))),
          gate?.assets && h("div", { className: "learning-meta" },
            gate.assets.goldSetVersions?.length > 0 ? h("span", null, `Gold ${gate.assets.goldSetVersions.join("、")}`) : h("span", null, t("尚无启用的 Gold Set")),
            gate.assets.regressionSuiteVersions?.length > 0 && h("span", null, `${t("回归集")} ${gate.assets.regressionSuiteVersions.join("、")}`),
            gate.latestRun && h("span", null, `${t("上次门禁")} ${timeText(gate.latestRun.createdAt || gate.latestRun.updatedAt)}`),
            gate.assets.coverage?.valid === false && h("span", null, t("资产已更新，需要重跑门禁"))),
          h("p", { className: "muted" }, gate?.assets?.coverage?.reason || (gateRunning ? t("门禁运行中，完成后自动更新结论。") : t("尚未运行门禁"))), gateRunning && h("div", { className: "progress-bar", "data-indeterminate": true }, h("span", null)), ...(gate?.latestRun?.blocking || []).map((item, index) => h("p", { className: "error", key: index }, item.message)),
          h(Button, { disabled: !candidateId, busy: model.view.operations[gateActionKey]?.pending, onClick: () => operation(gateActionKey, "/api/quality/runs", { skillId: candidateId }) }, t("运行门禁")), h(Feedback, { model, name: gateActionKey, t }),
          h("details", { className: "rule" }, h("summary", null, t("管理固定质量资产")), h("div", { className: "stack" }, h(Button, { onClick: previewGold, busy: model.view.operations["section:gold-preview"]?.pending }, t("从人工终稿预览 Gold Set")), h(Feedback, { model, name: "section:gold-preview", t }),
            gold && h("div", { className: "notice" }, `${gold.candidates?.length || 0} ${t("个样本")}`, gold.candidates?.length > 0 && h(Button, { onClick: () => operation("create-gold", "/api/quality/gold-sets", { samples: gold.candidates, status: "active", changeNote: "从人工终稿生成" }), busy: model.view.operations["create-gold"]?.pending }, t("确认建立并启用"))), h(Feedback, { model, name: "create-gold", t }),
            h(Button, { onClick: () => operation("build-regression", "/api/quality/regression-suites"), busy: model.view.operations["build-regression"]?.pending }, t("按最新证据重建回归集")), h(Feedback, { model, name: "build-regression", t })))),
        step === "activate" && h("section", { className: "card stack" }, h("h3", null, t("启用候选")), h("p", null, t(canPromote ? "当前候选评测和门禁已通过，可由你确认启用。" : "需要当前候选的配对评测通过，且门禁结论覆盖最新质量资产。")), !canPromote && h("p", { className: "muted" }, `${t("还差")}：${evaluationRunning ? t("评测进行中") : evaluation ? t("门禁检查") : t("先完成评测")}`),
          h(Button, { primary: true, disabled: !canPromote, busy: model.view.operations[activationKey]?.pending, onClick: () => operation(activationKey, `/api/learning/skills/${encodeURIComponent(candidateId)}/activate`) }, t("确认启用候选")), h(Feedback, { model, name: activationKey, t })),
        h("details", { className: "card" }, h("summary", null, t("风格规范"), ` · ${data.styleProfiles?.length || 0}`), h("div", { className: "stack" }, ...(data.styleProfiles || []).slice(styleOffset, styleOffset + 20).map((item) => {
          const key = `style:${item.id}`;
          return h("article", { className: "resource-row", key }, h("strong", null, skillLabel(item, model.workspace?.project?.name || t("当前项目"), model.view.projectId)),
            h("div", { className: "learning-meta" }, h("span", { className: "badge" }, `v${item.version || 1}`), h("span", null, `${t("更新于")} ${timeText(item.updatedAt)}`), h("span", null, stateText(item.status, t))),
            h(FileChips, { files: item.evidenceFiles, missing: item.evidenceFilesMissing, t }), h("details", null, h("summary", null, t("规范内容")), h("div", { className: "preview-text" }, item.instruction || "")), item.status === "draft" && h("div", { className: "button-row" }, h(Button, { small: true, onClick: () => operation(`evaluate:${key}`, `/api/style-profiles/${encodeURIComponent(item.id)}/evaluate`), busy: model.view.operations[`evaluate:${key}`]?.pending }, t("评测")), h("details", null, h("summary", null, t("激活")), h("p", { className: "muted" }, t("人工激活后才用于后续任务。")), h(Button, { small: true, onClick: () => operation(`activate:${key}`, `/api/style-profiles/${encodeURIComponent(item.id)}/activate`), busy: model.view.operations[`activate:${key}`]?.pending }, t("确认启用")))), h(Feedback, { model, name: `evaluate:${key}`, t }), h(Feedback, { model, name: `activate:${key}`, t }));
        }), !data.styleProfiles?.length && h(Empty, { title: "暂无条目", t }), h(Pager, { offset: styleOffset, total: data.styleProfiles?.length || 0, onChange: setStyleOffset, t }))), h(LearningEvidence, { model, t }));
    }
    function ModelSettingsStatus({ model, t, selection, setSelection }) {
      const load = (token) => model.request({ action: "model" }, token);
      const info = useSection(model, "settings-model", load);
      const catalog = useSection(model, "settings-model-catalog", () => model.modelCatalog());
      const operation = model.view.operations["section:settings-model"];
      const saving = model.view.operations["model-select"]?.pending, kamiSaving = model.view.operations["model-route"]?.pending;
      const [kamiMode, setKamiMode] = useState(null), [kamiRole, setKamiRole] = useState(null);
      useEffect(() => {
        if (!info) return;
        setKamiMode((current) => current ?? (info.kami ? "custom" : "follow"));
        setKamiRole((current) => current ?? (info.kami ? { ...info.kami } : null));
      }, [info]);
      useEffect(() => { if (info && !selection) { const route = info.session || info; setSelection({ provider: route.provider, model: route.model, reasoningEffort: route.reasoningEffort || "" }); } }, [info, selection]);
      const groups = catalog?.groups || [], group = groups.find((item) => item.id === selection?.provider), selected = group?.models.find((item) => item.id === selection?.model);
      const kamiGroup = groups.find((item) => item.id === (kamiRole?.provider || (info?.kami || {}).provider)), kamiSelected = kamiGroup?.models.find((item) => item.id === (kamiRole?.model || (info?.kami || {}).model));
      const choose = (provider, selectedModel) => setSelection({ provider, model: selectedModel?.id || "", reasoningEffort: selectedModel?.reasoning?.defaultEffort || "" });
      const chooseKami = (provider, selectedModel) => setKamiRole({ provider, model: selectedModel?.id || "", reasoningEffort: selectedModel?.reasoning?.defaultEffort || "" });
      const refresh = async () => { await model.loadSection("settings-model-catalog", () => model.modelCatalog()); const result = await model.loadSection("settings-model", load); if (result.ok) { setSelection(null); setKamiMode(null); setKamiRole(null); } };
      const apply = () => model.perform("model-select", async (token) => {
        if (!model.valid(token)) throw new Error("操作所属的会话或工作区已切换");
        await model.selectModel(model.sessionId, { provider: selection.provider, model: selection.model, ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}) });
        token.view.sections["settings-model"] = null;
        const current = await model.request({ action: "model" }, token);
        token.view.sections["settings-model"] = current;
        const route = current.session || (current.routeSource === "session" ? current : null);
        if (route) setSelection({ provider: route.provider, model: route.model, reasoningEffort: route.reasoningEffort || "" });
        return "模型与思考强度已应用";
      });
      const follow = (kamiMode || (info?.kami ? "custom" : "follow")) === "follow";
      const saveKami = () => model.perform("model-route", async (token) => {
        if (!model.valid(token)) throw new Error("操作所属的会话或工作区已切换");
        const route = follow ? null : { provider: kamiRole?.provider || "", model: kamiRole?.model || "", ...(kamiRole?.reasoningEffort ? { reasoningEffort: kamiRole.reasoningEffort } : {}) };
        const value = await model.request({ action: "model-route", route }, token);
        token.view.sections["settings-model"] = value;
        setKamiMode(value.kami ? "custom" : "follow"); setKamiRole(value.kami ? { ...value.kami } : null);
        const session = value.session || (value.routeSource === "session" ? value : null);
        if (session) setSelection({ provider: session.provider, model: session.model, reasoningEffort: session.reasoningEffort || "" });
        return value.kami ? "Kami 任务模型已保存" : "Kami 任务模型改为跟随 DSH 会话模型";
      });
      const effective = info && !operation?.error ? info : null, sessionInfo = effective ? effective.session || (effective.routeSource === "session" ? effective : null) : null;
      return h(React.Fragment, null,
        h("section", { className: "card stack", "aria-label": t("Kami 任务模型") },
          h("div", { className: "section-heading" }, h("h3", null, t("Kami 任务模型")), h(Button, { small: true, disabled: saving, busy: operation?.pending, onClick: refresh }, t("刷新模型信息"))),
          h("p", { className: "muted" }, t("用于翻译、语境分析、QA 和学习评测等 Kami 任务。默认跟随 DSH 会话模型；单独指定后不影响 DSH 对话与 Agent。")),
          h("label", null, t("Kami 任务模型来源"), h("select", { "aria-label": t("Kami 任务模型来源"), value: follow ? "follow" : "custom", disabled: saving || kamiSaving, onChange: (event) => { const next = event.target.value; setKamiMode(next); if (next === "custom" && !kamiRole) { const first = groups[0]; chooseKami(first?.id || "", first?.models?.[0]); } } },
            h("option", { value: "follow" }, t("跟随 DSH 会话模型")), h("option", { value: "custom" }, t("单独指定模型")))),
          !follow && h("div", { className: "stack" },
            h("label", null, t("Kami 提供商"), h("select", { "aria-label": t("Kami 提供商"), value: kamiRole?.provider || "", disabled: saving || kamiSaving || !groups.length, onChange: (event) => { const next = groups.find((item) => item.id === event.target.value); chooseKami(next.id, next.models[0]); } },
              !kamiGroup && kamiRole?.provider && h("option", { value: kamiRole.provider }, kamiRole.provider), ...groups.map((item) => h("option", { key: item.id, value: item.id }, item.name || item.id)))),
            h("label", null, t("Kami 模型"), h("select", { "aria-label": t("Kami 模型"), value: kamiRole?.model || "", disabled: saving || kamiSaving || !kamiGroup?.models.length, onChange: (event) => chooseKami(kamiGroup.id, kamiGroup.models.find((item) => item.id === event.target.value)) },
              !kamiSelected && kamiRole?.model && h("option", { value: kamiRole.model }, kamiRole.model), ...(kamiGroup?.models || []).map((item) => h("option", { key: item.id, value: item.id }, item.name || item.id)))),
            h("label", null, t("Kami 思考强度"), h("select", { "aria-label": t("Kami 思考强度"), value: kamiSelected?.reasoning ? kamiRole?.reasoningEffort || "" : "", disabled: saving || kamiSaving || !kamiSelected?.reasoning, onChange: (event) => setKamiRole({ ...kamiRole, reasoningEffort: event.target.value }) },
              h("option", { value: "" }, t(kamiSelected?.reasoning ? "提供商默认" : "该模型未提供思考强度选项")), ...(kamiSelected?.reasoning?.efforts || []).map((effort) => h("option", { key: effort.id, value: effort.id }, t(({ off: "关闭思考", low: "低", medium: "中", high: "高", max: "最高" })[effort.id] || effort.name || effort.id)))))),
          h("div", { className: "button-row" }, h(Button, { primary: true, busy: kamiSaving, disabled: saving || (!follow && (!kamiGroup || !kamiSelected)), onClick: saveKami }, t("保存 Kami 模型"))),
          h(Feedback, { model, name: "model-route", t }),
          h("Feedback", { model, name: "section:settings-model-catalog", retry: refresh, t }),
          ...(catalog?.failures || []).map((failure) => h("p", { key: failure.id, className: "muted" }, `${failure.name}：${failure.message}`)),
          effective && h("p", { className: "muted" }, effective.kami ? `${t("当前 Kami 任务模型")}：${effective.kami.provider} / ${effective.kami.model}` : t("当前 Kami 任务模型：跟随 DSH 会话模型"))),
        h("section", { className: "card stack", "aria-label": t("DSH 会话模型") },
          h("h3", null, t("DSH 会话模型（对话与 Agent）")),
          h("p", { className: "muted" }, t("模型与思考强度同步到 DSH 会话，DSH 同时记住默认选择。新任务使用新选择，已运行的任务沿用启动时的模型。")),
          selection && h("div", { className: "stack" },
            h("label", null, t("提供商"), h("select", { "aria-label": t("提供商"), value: selection.provider, disabled: saving || !groups.length, onChange: (event) => { const next = groups.find((item) => item.id === event.target.value); choose(next.id, next.models[0]); } },
              !group && h("option", { value: selection.provider }, selection.provider), ...groups.map((item) => h("option", { key: item.id, value: item.id }, item.name || item.id)))),
            h("label", null, t("模型"), h("select", { "aria-label": t("模型"), value: selection.model, disabled: saving || !group?.models.length, onChange: (event) => choose(group.id, group.models.find((item) => item.id === event.target.value)) },
              !selected && h("option", { value: selection.model }, selection.model), ...(group?.models || []).map((item) => h("option", { key: item.id, value: item.id }, item.name || item.id)))),
            h("label", null, t("思考强度"), h("select", { "aria-label": t("思考强度"), value: selected?.reasoning ? selection.reasoningEffort : "", disabled: saving || !selected?.reasoning, onChange: (event) => setSelection({ ...selection, reasoningEffort: event.target.value }) },
              h("option", { value: "" }, t(selected?.reasoning ? "提供商默认" : "该模型未提供思考强度选项")), ...(selected?.reasoning?.efforts || []).map((effort) => h("option", { key: effort.id, value: effort.id }, t(({ off: "关闭思考", low: "低", medium: "中", high: "高", max: "最高" })[effort.id] || effort.name || effort.id)))))),
          h("div", { className: "button-row" }, h(Button, { primary: true, busy: saving, disabled: !selected, onClick: apply }, t("应用模型与思考强度"))),
          h(Feedback, { model, name: "model-select", t }),
          sessionInfo && h("div", { className: "stack" },
            h("strong", null, `${sessionInfo.provider} / ${sessionInfo.model}`),
            h("span", null, `${t("思考强度")}：${sessionInfo.reasoningEffort || t("提供商默认")}`),
            h("span", null, `${t("实际初始输出上限")}：${sessionInfo.maxTokens ?? t("提供商未返回数值")} ${sessionInfo.maxTokens ? "token" : ""}`),
            h("span", { className: "muted" }, t(sessionInfo.source === "kami" ? "输出预算来源：Kami 已保存设置" : "输出预算来源：DSH 会话或提供商"))),
          h(Feedback, { model, name: "section:settings-model", retry: () => model.loadSection("settings-model", load), t })));
    }
    function SettingsView({ model, t }) {
      const data = useSection(model, "settings", (token) => model.invoke("/api/settings", "GET", undefined, token));
      const loadProject = (token) => model.invoke(model.path(`/api/projects/${encodeURIComponent(token.view.projectId)}`, {}, token), "GET", undefined, token);
      const project = useSection(model, "settings-project", loadProject);
      const [active, setActive] = useState("general"), [settings, setSettings] = useState(null), [projectSettings, setProjectSettings] = useState(null);
      const [modelSelection, setModelSelection] = useState(null);
      const [directory, setDirectory] = useState(model.workspace?.config?.outputDirectory || "outputs");
      useEffect(() => { if (data) setSettings(data.settings || data); }, [data]);
      useEffect(() => { if (project) setProjectSettings(structuredClone(project.settings)); }, [project]);
      const groups = data?.groups || [], rules = project?.qaRuleMetadata || [];
      const titles = { grouping: "分组翻译", model: "模型", quality: "质量参数", reference: "参考资料", learning: "学习与评测", retrieval: "检索", orthography: "标点", performance: "性能", logs: "日志" };
      const categories = { general: ["folder", "输出目录与数据备份"], qa: ["check", "规则开关与严重度"], model: ["model", "模型选择与输出预算"], quality: ["check", "评分与质量阈值"], reference: ["context", "原件查阅与工具轮数"], learning: ["learning", "样本积累与评测"], retrieval: ["search", "资源匹配与检索"], orthography: ["terms", "文字与标点规范"], performance: ["settings", "任务执行参数"], logs: ["logs", "运行日志与模型思考"] };
      const tabs = [{ id: "general", title: "常规与备份" }, { id: "qa", title: "QA 规则" }, ...groups.map((group) => ({ id: group.group, title: titles[group.group] || group.fields[0]?.label || group.group }))];
      categories.grouping = ["tasks", "初译与校对的分组上限"];
      const group = groups.find((item) => item.group === active), qa = active === "qa", saving = model.view.operations[qa ? "qa-settings-save" : "settings-save"]?.pending;
      const save = () => model.perform("settings-save", async (token) => {
        const result = await model.invoke("/api/settings", "POST", settings, token);
        token.view.sections.settings = { ...data, ...result }; setSettings(result.settings);
        if (active === "model") await model.loadSection("settings-model", (token) => model.request({ action: "model" }, token));
        return result.notes?.map((item) => `${item.label}：${item.note}`).join("；") || "已保存";
      });
      const saveQa = () => model.perform("qa-settings-save", async (token) => {
        const result = await model.invoke(model.path(`/api/projects/${encodeURIComponent(token.view.projectId)}`, {}, token), "PATCH", { settings: projectSettings }, token);
        token.view.sections["settings-project"] = { ...project, ...result }; setProjectSettings(result.settings);
        return "已保存 QA 规则";
      });
      const changeRule = (rule, patch) => setProjectSettings((current) => ({ ...current, qa: { ...current.qa, rules: { ...current.qa.rules, [rule.id]: { ...(current.qa.rules[rule.id] || { enabled: rule.defaultEnabled, severity: rule.defaultSeverity }), ...patch } } } }));
      const switchTab = (event, index) => {
        const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : event.key === "ArrowRight" ? (index + 1) % tabs.length : event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length : null;
        if (next === null) return;
        event.preventDefault(); setActive(tabs[next].id); event.currentTarget.parentElement.children[next].focus();
      };
      return h("div", { className: "stack settings-view" }, h(PageHeading, { icon: "settings", title: "设置", description: "管理本地参数与当前项目的 QA 规则。", t }),
        h("nav", { className: "settings-tabs", role: "tablist", "aria-label": t("设置分类") }, ...tabs.map((tab, index) => h("button", { type: "button", key: tab.id, id: `kami-settings-tab-${tab.id}`, role: "tab", "aria-label": t(tab.title), "aria-selected": active === tab.id, "aria-controls": `kami-settings-panel-${tab.id}`, tabIndex: active === tab.id ? 0 : -1, onClick: () => setActive(tab.id), onKeyDown: (event) => switchTab(event, index) }, h(Glyph, { name: categories[tab.id]?.[0] || "settings", size: 18 }), h("span", { className: "tab-copy" }, h("strong", null, t(tab.title)), categories[tab.id] && h("small", null, t(categories[tab.id][1])))))),
        h(Feedback, { model, name: "section:settings", retry: () => model.loadSection("settings", (token) => model.invoke("/api/settings", "GET", undefined, token)), t }),
        h("section", { className: "stack settings-content", role: "tabpanel", id: `kami-settings-panel-${active}`, "aria-labelledby": `kami-settings-tab-${active}` },
          active === "general" ? h(React.Fragment, null,
            h("section", { className: "card stack" }, h("div", null, h("h3", null, t("工作区输出目录")), h("p", { className: "muted" }, t("配置工作区输出目录，或备份本地数据库。"))), h("label", null, t("工作区输出目录"), h("input", { value: directory, placeholder: t("输入相对目录，例如 outputs"), onChange: (event) => setDirectory(event.target.value) })), h("div", { className: "button-row" }, h(Button, { primary: true, disabled: !directory.trim(), busy: model.view.operations.directory?.pending, onClick: () => model.perform("directory", async (token) => { await model.request({ action: "workspace", actionType: "configure", resources: { outputDirectory: directory.trim() } }, token); await model.refresh(); return "已保存输出目录"; }) }, t("保存输出目录"))), h(Feedback, { model, name: "directory", t })),
            h("section", { className: "card" }, h("h3", null, t("备份本地数据库")), h("p", { className: "muted" }, t("保存当前本地数据库的完整副本。")), h(Button, { busy: model.view.operations.backup?.pending, onClick: () => model.perform("backup", async (token) => { const result = await model.request({ action: "backup" }, token); return result.path; }) }, t("备份本地数据库")), h(Feedback, { model, name: "backup", t })))
          : qa ? h(React.Fragment, null,
            h("div", null, h("div", { className: "section-heading" }, h("h3", null, t("本地 QA 规则")), h("span", { className: "badge" }, `${t("当前项目")} · ${project?.name || model.workspace?.project?.name || ""}`)), h("p", { className: "muted" }, t("保存后用于当前项目的后续 QA 检查；文件和标签结构规则始终启用。"))),
            h(Feedback, { model, name: "section:settings-project", retry: () => model.loadSection("settings-project", loadProject), t }),
            projectSettings && [...new Set(rules.map((rule) => rule.group))].map((name) => h("section", { className: "stack", key: name }, h("h3", null, name), h("div", { className: "card" }, ...rules.filter((rule) => rule.group === name).map((rule) => {
              const value = projectSettings.qa?.rules?.[rule.id] || { enabled: rule.defaultEnabled, severity: rule.defaultSeverity }, enabled = rule.fixed || value.enabled !== false;
              return h("article", { className: "qa-rule", key: rule.id, "data-disabled": !enabled }, h("div", null, h("strong", null, rule.label), h("p", { className: "muted" }, rule.description)), h("div", { className: "qa-rule-controls" },
                h("label", null, h("input", { className: "settings-toggle", type: "checkbox", role: "switch", "aria-label": rule.label, checked: enabled, disabled: rule.fixed || saving, onChange: (event) => changeRule(rule, { enabled: event.target.checked }) }), h("span", null, t(rule.fixed ? "始终启用" : enabled ? "已启用" : "已关闭"))),
                h("select", { "aria-label": `${rule.label}${t("的严重度")}`, value: rule.fixed ? rule.defaultSeverity : value.severity, disabled: rule.fixed || !enabled || saving, onChange: (event) => changeRule(rule, { severity: event.target.value }) }, ...rule.severities.map((severity) => h("option", { key: severity, value: severity }, t(({ error: "阻断", warning: "警告", info: "提示" })[severity] || severity))))));
            })))))
          : h(React.Fragment, null, h("h3", null, t(titles[active] || group?.fields[0]?.label || active)),
            active === "model" && h(React.Fragment, null, h(ModelSettingsStatus, { model, t, selection: modelSelection, setSelection: setModelSelection }), h("p", { className: "muted" }, t("输出预算适用于本机所有 Kami 项目的翻译、语境分析和 QA。保存后从下一次模型调用生效；已发出的请求继续使用原参数。"))),
            active === "reference" && h("section", { className: "card stack" }, h("h3", null, t("直接查阅工作区原件")),
              h("p", null, t("在「资产」中关联参考资料与风格指南；翻译和质检使用当前 DSH 会话的文件、搜索及文档工具按需查阅。")),
              h("p", { className: "muted" }, t("不预先拆分片段或建立全文索引。Office、PDF 和图片由对应工具读取，返回容量由原生工具控制。")),
              h("p", null, t("人工风格指南是必读规范，关闭参考资料不会跳过指南。指南读取失败时任务报错，不会把查阅说明保存为译文。")),
              h("p", { className: "muted" }, t("保存后用于后续翻译与质检查阅；已开始的查阅沿用启动时的轮数。"))),
            active === "logs" && h(LogsControls, { model, t }),
            settings && group && h("div", { className: "card settings-fields" }, ...group.fields.filter((field) => active !== "reference" || ["reference.enabled", "reference.nativeMaxRounds"].includes(field.path)).map((field) => {
              const keys = field.path.split("."), value = keys.reduce((object, key) => object?.[key], settings), boolean = typeof value === "boolean";
              const change = (next) => { const updated = structuredClone(settings); let object = updated; for (const key of keys.slice(0, -1)) object = object[key] ??= {}; object[keys.at(-1)] = next; setSettings(updated); };
              return h("label", { className: "setting-field", key: field.path }, h("span", null, h("strong", null, field.label), h("p", { className: "muted" }, field.hint)), h("input", { className: boolean ? "settings-toggle" : undefined, type: boolean ? "checkbox" : typeof value === "number" ? "number" : "text", role: boolean ? "switch" : undefined, "aria-label": field.label, disabled: saving, min: field.min, max: field.max, step: field.step, value: boolean ? undefined : value ?? "", checked: boolean ? value : undefined, onChange: (event) => change(boolean ? event.target.checked : typeof value === "number" ? Number(event.target.value) : event.target.value) }));
            })))),
        active !== "general" && h("footer", { className: "settings-footer" }, h("div", null, h("p", { className: "muted" }, t(qa ? "只保存当前项目的 QA 规则。" : "参数修改会一并保存；切换标签页保留未保存内容。")), h(Feedback, { model, name: qa ? "qa-settings-save" : "settings-save", t })), h(Button, { primary: true, onClick: qa ? saveQa : save, disabled: qa ? !projectSettings : !settings, busy: saving }, t(qa ? "保存 QA 规则" : active === "model" ? "保存模型设置" : "保存参数"))));
    }
    function AttentionBanner({ model, t, openTasks }) {
      const [choice, setChoice] = useState("");
      const files = model.view.files.filter((file) => file.attention);
      if (!files.length) return null;
      const file = files.find((item) => item.batchId === choice) || files.find((item) => item.batchId === model.view.selectedId) || files[0];
      const { verb, label, count, unit, reason, failedOnly } = file.attention;
      const current = file.batchId === model.view.selectedId && model.view.run?.batchId === file.batchId;
      const operation = `${verb}:${file.batchId}`;
      const handle = async () => {
        openTasks();
        if (!current) { await model.select(file.batchId); return; }
        await model.retry(verb, undefined, failedOnly);
        await model.refresh();
      };
      return h("section", { className: "attention-banner", "aria-label": t("任务等待手动处理") },
        h("div", { className: "attention-copy", role: "status" }, h("strong", null, t("任务等待手动处理")),
          files.length === 1 ? h("div", { className: "attention-file" }, file.filename) : h("select", { "aria-label": t("待处理任务"), value: file.batchId, onChange: (event) => setChoice(event.target.value) }, ...files.map((f) => h("option", { key: f.batchId, value: f.batchId }, f.filename))),
          h("p", { title: reason }, count > 0 && `${count} ${t(unit === "项" ? "项待处理" : "段待处理")} · `, reason)),
        h(Button, { primary: true, small: true, disabled: current && (editingLocked(model.view.run) || model.view.run.contextBriefPending || model.dirty() || verb === "term-survey" && model.view.run.segments.some(segment => segment.accepted)), busy: model.view.operations[operation]?.pending, onClick: handle }, t(current ? label : "查看待处理任务")),
        current && model.view.operations[operation]?.error && h(Feedback, { model, name: operation, t }));
    }
    function LogsControls({ model, t }) {
      const logs = model.view.logs;
      const settings = logs.settings, stats = logs.stats || settings?.thinking || null;
      const [confirming, setConfirming] = useState("");
      useEffect(() => { if (!settings) model.loadLogs(); }, [model]);
      const clear = (scope) => {
        if (confirming !== scope) { setConfirming(scope); return; }
        setConfirming("");
        model.clearLogCache(scope);
      };
      return h("section", { className: "card stack" },
        h("div", null, h("h3", null, t("日志与缓存")), h("p", { className: "muted" }, t("运行日志和模型思考只写在本机，不上传，也不进入后续提示词；清空只影响排查记录，不影响批次、术语和译文。"))),
        h("p", { className: "muted" }, `${t("运行日志")} ${sizeText(settings?.fileBytes || 0)} · ${t("模型思考")} ${sizeText(stats?.totalBytes || 0)}`),
        h("div", { className: "button-row" },
          h(Button, { small: true, onClick: () => clear("thinking") }, t(confirming === "thinking" ? "确认清空模型思考" : "清空模型思考")),
          h(Button, { small: true, onClick: () => clear("runtime") }, t(confirming === "runtime" ? "确认清空运行日志" : "清空运行日志")),
          h(Button, { small: true, primary: true, onClick: () => clear("all") }, t(confirming === "all" ? "确认全部清空" : "全部清空"))),
        h(Feedback, { model, name: "logs-clear", t }));
    }
    function LogsView({ model, t }) {
      const logs = model.view.logs;
      const [tab, setTab] = useState("runtime"), [query, setQuery] = useState(logs.search || "");
      useEffect(() => { model.loadLogs(); }, [model, model.scopeKey, model.visible]);
      const search = () => { logs.search = query; return model.loadLogs(); };
      const levelLabel = { debug: "调试", info: "信息", warn: "警告", error: "错误" };
      const runtimeRows = (logs.runtime || []).map((entry, index) => h("article", { className: "card stack", key: `${entry.ts}-${index}` },
        h("div", { className: "section-heading" }, h("span", { className: "badge" }, t(levelLabel[entry.level] || entry.level)), h("span", { className: "muted" }, timeText(entry.ts)), entry.kind === "thinking" && h("span", { className: "badge" }, t("模型思考"))),
        h("p", null, entry.message),
        entry.detail && h("p", { className: "muted" }, entry.detail)));
      const thinkingRows = (logs.thinking || []).map((item) => h("article", { className: "card stack", key: item.id },
        h("div", { className: "section-heading" }, h("strong", null, item.label), h("span", { className: "muted" }, timeText(item.ts))),
        h("p", { className: "muted" }, [item.model || "—", item.effort || "默认强度", `${item.chars} 字`, item.truncated ? "已截断" : "", item.context?.batchId ? `批次 ${item.context.batchId}` : "", item.context?.segmentId ? `句段 ${item.context.segmentId}` : ""].filter(Boolean).join(" · ")),
        item.snippet && h("p", null, item.snippet),
        h("div", { className: "button-row" },
          h(Button, { small: true, onClick: () => model.loadThinkingText(item.id) }, t("查看思考")),
          logs.texts[item.id] && h(Button, { small: true, quiet: true, onClick: () => navigator.clipboard?.writeText(logs.texts[item.id]) }, t("复制全文"))),
        logs.texts[item.id] && h("pre", null, logs.texts[item.id])));
      const rows = tab === "thinking" ? thinkingRows : runtimeRows;
      return h("div", { className: "stack logs-view" },
        h(PageHeading, { icon: "logs", title: "日志", description: "后台报错、任务进度，以及每次模型调用的思考，都留在这里。", t }),
        h(LogsControls, { model, t }),
        h("div", { className: "type-tabs section-tabs", "aria-label": t("日志分类") },
          h("button", { type: "button", "aria-pressed": tab === "runtime", onClick: () => setTab("runtime") }, h(Glyph, { name: "logs" }), h("span", { className: "tab-copy" }, h("span", null, t("运行日志")))),
          h("button", { type: "button", "aria-pressed": tab === "thinking", onClick: () => setTab("thinking") }, h(Glyph, { name: "model" }), h("span", { className: "tab-copy" }, h("span", null, t("模型思考"))))),
        h("div", { className: "button-row" },
          h("input", { "aria-label": t("搜索日志"), placeholder: t("搜索日志或思考正文"), value: query, onChange: (event) => setQuery(event.target.value), onKeyDown: (event) => { if (event.key === "Enter") search(); } }),
          h(Button, { small: true, onClick: search }, t("搜索"))),
        logs.error && h("div", { className: "feedback error", role: "alert" }, logs.error),
        logs.loading && !rows.length ? h("p", { className: "muted" }, t("读取中…"))
          : rows.length ? h("div", { className: "stack" }, ...rows)
            : h(Empty, { title: "还没有记录", description: tab === "thinking" ? "开启「记录模型思考」后，执行一次翻译或检查就会出现。" : "执行一次翻译或检查后这里会出现记录。", t }));
    }
    function WorkspaceBody({ model, t, scrollRef }) {
      const [tab, setTab] = useState("任务"), [binding, setBinding] = useState(false);
      useEffect(() => { scrollRef.current?.scrollTo({ top: 0 }); }, [tab, scrollRef]);
      const bound = Boolean(model.view.projectId), showBinding = !bound || binding;
      const content = tab === "任务" ? h(TaskView, { model, t }) : tab === "资产" ? h(AssetsView, { model, t }) : tab === "学习" ? h(LearningView, { model, t }) : tab === "审校" ? h(StandaloneQa, { model, t }) : tab === "日志" ? h(LogsView, { model, t }) : h(SettingsView, { model, t });
      return h(React.Fragment, null, h("div", { className: "masthead" }, h("header", { className: "brand-row" }, h(BrandMark, { size: 36 }), h("div", { className: "brand-name" }, h("h1", null, t("Kami 翻译工作台")), h("div", { className: "eyebrow" }, "KAMI · JA / ZH-CN")), h("div", { className: `connection ${model.connected ? "" : "error"}`, role: "status" }, h("span", { className: "connection-dot", "aria-hidden": true }), h("span", { className: "connection-label" }, t(model.connected ? "已连接" : model.connection.pending ? "连接中" : "连接失败")))),
        h("div", { className: "workspace-bar" }, h(Glyph, { name: "folder", size: 14 }), h("span", { className: "workspace-path", title: model.workspace?.workspace }, model.workspace?.workspace || t("当前工作区")), h("button", { type: "button", className: "project-chip quiet", title: t("更换项目"), onClick: () => setBinding(!binding) }, model.workspace?.project?.name || t("尚未绑定项目")), h("button", { type: "button", className: "icon-button quiet", title: t("刷新"), "aria-label": t("刷新"), onClick: () => model.refresh() }, h(Glyph, { name: "refresh", size: 14 }))),
        h("nav", { className: "main-nav", "aria-label": "Kami" }, ...[["任务", "tasks"], ["资产", "assets"], ["学习", "learning"], ["审校", "check"], ["日志", "logs"], ["设置", "settings"]].map(([label, icon]) => h("button", { type: "button", key: label, "aria-pressed": tab === label, onClick: () => setTab(label) }, h(Glyph, { name: icon, size: 17 }), t(label)))),
        bound && h(AttentionBanner, { model, t, openTasks: () => setTab("任务") })),
        h("div", { className: "body" }, model.connection.error && h("div", { className: "feedback error", role: "alert" }, model.connection.error, h(Button, { small: true, onClick: () => model.refresh() }, t("重试"))),
          showBinding && model.workspace && h(BindingForm, { model, t, close: () => setBinding(false) }), bound && content));
    }
    function Workbench(props) {
      const [, render] = useState(0), modelRef = useRef(null), scrollRef = useRef(null);
      if (!modelRef.current) modelRef.current = new WorkbenchModel({ sessionId: props.sessionId, call: props.call, prompt: props.prompt, modelCatalog: props.modelCatalog, selectModel: props.selectModel, visible: props.visible !== false });
      const model = modelRef.current, t = props.t || ((key) => key);
      useEffect(() => model.subscribe(() => render((value) => value + 1)), [model]);
      useEffect(() => {
        model.setVisible(props.visible !== false);
        if (props.visible === false) return;
        let active = false;
        const refresh = async () => { if (active) return; active = true; try { await model.refresh(); } finally { active = false; } };
        refresh(); const timer = setInterval(refresh, 5000);
        return () => { clearInterval(timer); model.setVisible(false); };
      }, [model, props.visible]);
      return h("main", { className: "kami", ref: scrollRef, "aria-label": t("Kami 翻译工作台") }, h("style", null, css), h(WorkspaceBody, { model, t, scrollRef, key: model.scopeKey || "loading" }));
    }
    return {
      inject: ["slots", "locale", "remote", "remote.session", "sessions", "sidebarRight", "sidebarRightTabs"],
      async apply(ctx) {
        ctx.effect(() => ctx.locale.register("kami-dsh", { zh, en: words }));
        const json = { mode: "strict", typeSymbol: "kami-dsh#Json", jsonSchema: {}, create: () => ({ parse(value) {
          return JSON.parse(JSON.stringify(value, (_key, item) => {
            if (["undefined", "function", "symbol"].includes(typeof item) || typeof item === "number" && !Number.isFinite(item)) throw new TypeError("Kami operation must contain JSON values");
            return item;
          }));
        } }) };
        const sessionId = { mode: "strict", typeSymbol: "@deepseek-ai/dsh-session/types#SessionId", jsonSchema: { type: "string" }, create: () => ({ parse(value) {
          if (typeof value !== "string" || !value) throw new TypeError("Kami session id must be a nonempty string");
          return value;
        } }) };
        const unmountRemote = await ctx.remote.$mount({ package: "kami-dsh", descriptors: [{
          id: "kami-dsh#kamiUi/invoke", service: "kamiUi", namespace: "kamiUi", method: "invoke", invocation: { kind: "direct" },
          parameters: [{ name: "agent", wire: "agentId", source: "lookup", lookup: "agent", codec: sessionId }, { name: "operation", wire: "operation", source: "json", codec: json }],
          cancellation: { parameter: "signal" }, result: json
        }] });
        ctx.effect(() => unmountRemote);
        await ctx.inject(["remote.kamiUi"], (ctx) => {
          const call = async (session, operation) => {
            if (!session) throw new Error("请先打开一个 DSH 翻译会话");
            const result = await ctx.remote.kamiUi.invoke(session, operation);
            if (!result.ok) throw new Error(result.error.message);
            return result.value;
          };
          const prompt = async (sessionId, text, workspace) => {
            const state = await call(sessionId, { action: "workspace" });
            if (!state.isKamiSession || state.workspace !== workspace) throw new Error("当前会话与工作区的 Kami 预设不匹配，请新建翻译会话");
            const result = await ctx.remote.session.prompt({ requestId: crypto.randomUUID(), sessionId, mode: "queue", content: [{ type: "text", text }] }); if (!result.ok) throw new Error(result.error.message); return result.value; };
          const modelCatalog = async () => {
            if (!ctx.remote.session.modelCatalog) throw new Error("当前 DSH 未提供模型目录接口，请升级 DSH 后重试");
            const result = await ctx.remote.session.modelCatalog(); if (!result.ok) throw new Error(result.error.message); return result.value;
          };
          const selectModel = async (sessionId, selection) => {
            const result = await ctx.remote.session.selectModel({ sessionId, ...selection }); if (!result.ok) throw new Error(result.error.message); return result.value;
          };
          const startKamiSession = () => {
            const workspace = ctx.get?.("uiWorkspace");
            if (typeof workspace?.startSession !== "function") return false;
            try {
              Promise.resolve(workspace.startSession(undefined, { agentPreset: "kami-translator", whenDraftExists: "append" }))
                .catch((error) => console.warn("[Kami] 新建翻译会话失败", error));
              return true;
            } catch (error) {
              console.warn("[Kami] 新建翻译会话失败", error);
              return false;
            }
          };
          const openWorkbench = (sessionId) => {
            if (!sessionId || ctx.sidebarRight.mounted.getSnapshot() !== sessionId || ctx.sessions.list.getSnapshot().byId[sessionId]?.projectionValues?.agentPreset !== "kami-translator") return;
            const existing = ctx.sidebarRight.openTabs.getSnapshot().find((tab) => tab.sessionId === sessionId && tab.kind === WORKBENCH_KIND);
            if (existing) { ctx.sidebarRight.focus(existing.tabId); if (!ctx.sidebarRight.isExpanded()) ctx.sidebarRight.toggleExpanded(); }
            else ctx.sidebarRight.openTab(WORKBENCH_KIND);
          };
          const closeWorkbench = (sessionId) => {
            if (ctx.sidebarRight.mounted.getSnapshot() !== sessionId) return;
            for (const tab of ctx.sidebarRight.openTabs.getSnapshot()) if (tab.sessionId === sessionId && tab.kind === WORKBENCH_KIND) ctx.sidebarRight.close(tab.tabId);
          };
          const dictionary = (key) => ctx.locale.bind("kami-dsh")(key);
          ctx.effect(() => ctx.sidebarRightTabs.register({
            id: WORKBENCH_TYPE, kind: WORKBENCH_KIND, priority: "extension", keepMounted: true,
            title: () => dictionary("Kami 翻译工作台"),
            // guide 是 DSH 右侧栏/开始页的工具入口；没有它，插件只在已打开的 Kami 会话里可见。
            guide: [{
              id: WORKBENCH_KIND, order: 410,
              title: () => dictionary("Kami 翻译工作台"),
              description: () => dictionary("在右侧栏打开 Kami 翻译工作台；需要先有 Kami 翻译会话。"),
              icon: () => h(BrandMark, { size: 18 })
            }]
          }));
          ctx.slots.inject("sidebar.right.pane.tab", () => ctx.slots.register({ name: "sidebar.right.pane.tab", key: WORKBENCH_TYPE, locale: "kami-dsh", inject: () => ({ call, prompt, modelCatalog, selectModel, startKamiSession }) }, WorkbenchTab));
          ctx.slots.inject("sidebar.right.pane.tab.title", () => ctx.slots.register({ name: "sidebar.right.pane.tab.title", key: WORKBENCH_TYPE, locale: "kami-dsh" }, WorkbenchTitle));
          ctx.slots.inject("shell.overlay", () => ctx.slots.register({ name: "shell.overlay", id: "kami-session-panel", inject: () => ({ hooks: { kamiMounted: ctx.sidebarRight.mounted }, openWorkbench, closeWorkbench }) }, KamiPanelPresence));
          for (const name of ["conversation.hero.options", "conversation.session.header.utilities"]) ctx.slots.inject(name, () => ctx.slots.register({ name, id: "kami-workbench-open", locale: "kami-dsh", inject: () => ({ openWorkbench }) }, WorkbenchOpener));
        });
      }
    };
  }
});
