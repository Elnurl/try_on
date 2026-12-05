// GPU work is asynchronous: renderer.render() measures submission, not draw
// duration. Poll optional disjoint timer queries without gl.finish()/readbacks.
export function createGpuTimer(gl) {
  const ext = gl?.getExtension?.("EXT_disjoint_timer_query_webgl2") ||
    gl?.getExtension?.("EXT_disjoint_timer_query");
  if (!ext) return { begin() {}, end() {}, poll: () => null, dispose() {} };
  const modern = typeof gl.createQuery === "function";
  const create = () => modern ? gl.createQuery() : ext.createQueryEXT();
  const remove = (q) => modern ? gl.deleteQuery(q) : ext.deleteQueryEXT(q);
  const get = (q, available) => modern ?
    gl.getQueryParameter(q, available ? gl.QUERY_RESULT_AVAILABLE : gl.QUERY_RESULT) :
    ext.getQueryObjectEXT(q, available ? ext.QUERY_RESULT_AVAILABLE_EXT : ext.QUERY_RESULT_EXT);
  const pending = [];
  let active = null, latest = null;
  return {
    begin() {
      if (active || pending.length >= 4) return;
      const query = create();
      if (!query) return;
      if (modern) gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
      else ext.beginQueryEXT(ext.TIME_ELAPSED_EXT, query);
      active = query;
    },
    end() {
      if (!active) return;
      if (modern) gl.endQuery(ext.TIME_ELAPSED_EXT);
      else ext.endQueryEXT(ext.TIME_ELAPSED_EXT);
      pending.push(active);
      active = null;
    },
    poll() {
      if (gl.getParameter(ext.GPU_DISJOINT_EXT)) {
        while (pending.length) remove(pending.shift());
        latest = null;
        return null;
      }
      while (pending.length && get(pending[0], true)) {
        const query = pending.shift(), nanos = get(query, false);
        remove(query);
        if (Number.isFinite(nanos) && nanos >= 0) latest = nanos / 1e6;
      }
      return latest;
    },
    dispose() {
      if (active) {
        if (modern) gl.endQuery(ext.TIME_ELAPSED_EXT);
        else ext.endQueryEXT(ext.TIME_ELAPSED_EXT);
        remove(active);
        active = null;
      }
      while (pending.length) remove(pending.shift());
    },
  };
}
