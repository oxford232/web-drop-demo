// url -> { port, chunks, controller, receivedSize, size }
// 生命周期：注册时建 entry；fetch 前 chunk 暂存在 chunks；
// fetch 后 entry 获得 controller/receivedSize/size；完成或取消时删除 entry
const downloads = new Map();

const USER_CANCELED = 'USER_CANCELED';

const finishDownload = (url, entry) => {
  if (entry.controller) {
    try {
      entry.controller.close();
    } catch (e) {
      // 流可能已处于 closed/errored 状态
    }
  }
  downloads.delete(url);
};

const handleMessage = (e) => {
  const data = e.data;
  if (typeof data === "string") {
    if (data[0] === '0') {
      const url = data.substring(1);
      downloads.set(url, { port: e.target, chunks: [], controller: null, receivedSize: 0, size: 0 });
      e.target.postMessage("1" + url);
    }
    return;
  }

  // {url, data}: 带标签的数据块
  if (!data || typeof data !== "object" || data.url === undefined || data.data === undefined) return;
  const entry = downloads.get(data.url);
  // 不在表里：已取消/已完成/未知的下载，丢弃
  if (!entry) return;

  if (entry.controller) {
    // 流存活：直接入队
    try {
      entry.controller.enqueue(data.data);
      entry.receivedSize += data.data.length;
      if (entry.receivedSize >= entry.size) {
        finishDownload(data.url, entry);
      }
    } catch (err) {
      finishDownload(data.url, entry);
    }
  } else {
    // fetch 还没到达：暂存
    entry.chunks.push(data.data);
  }
};


self.addEventListener('message', (event) => {
  if (event.data.type === "SW_PORT_TRANSFER") {
    const { port } = event.data;
    port.onmessage = handleMessage;
  }
})


self.addEventListener('fetch', (event) => {
  const url = event.request.url;
  const entry = downloads.get(url);
  // 未注册，或已 fetch 过
  if (!entry || entry.controller) return;

  const parsedUrl = new URL(url);
  const name = decodeURIComponent(parsedUrl.searchParams.get('name'));
  const size = parseInt(parsedUrl.searchParams.get('size'), 10);
  const type = decodeURIComponent(parsedUrl.searchParams.get('type'));

  const buffered = entry.chunks;
  entry.chunks = null;
  entry.size = size;

  const stream = new ReadableStream({
    start(controller) {
      entry.controller = controller;
      entry.receivedSize = 0;
      if (buffered) {
        for (const data of buffered) {
          controller.enqueue(data);
          entry.receivedSize += data.length;
        }
      }
      if (entry.receivedSize >= size) {
        finishDownload(url, entry);
      }
    },
    cancel() {
      // 清理并通知主线程；不碰 controller（流已被浏览器取消，再操作会 throw）
      downloads.delete(url);
      entry.port.postMessage(USER_CANCELED + url);
    }
  });

  const headers = new Headers({
    'Content-Type': type,
    'Content-Disposition': 'attachment; filename="' + name + '"',
    'Content-Length': String(size)
  });

  event.respondWith(new Response(stream, { headers }));
});