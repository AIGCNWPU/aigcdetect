import { NovelImportError } from './core/novel-import.js';

export function createProxiedPageRequest(fetchImpl) {
  return async function proxiedPageRequest(target, limits) {
    const url = target.url;
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          Accept: 'text/html,application/xhtml+xml,text/plain;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9',
          'User-Agent': 'VERITAS-WebImporter/1.0 (+public content import)',
        },
        signal: AbortSignal.timeout(limits.timeoutMs),
      });
    } catch (error) {
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
        throw new NovelImportError('FETCH_TIMEOUT', '获取网页超时，请稍后重试或改用粘贴正文。', { status: 504, sourceUrl: url.href });
      }
      throw new NovelImportError('FETCH_FAILED', '无法获取目标网页，请稍后重试或改用粘贴正文。', { status: 502, sourceUrl: url.href });
    }
    const headers = {};
    response.headers.forEach((value, key) => { headers[key.toLowerCase()] = value; });
    delete headers['content-encoding'];
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel?.();
      return { status: response.status, headers, body: null };
    }
    const chunks=[];let bytes=0;
    const reader=response.body?.getReader();
    if(reader){
      try{
        while(true){
          const {done,value}=await reader.read();if(done)break;
          bytes+=value.byteLength;
          if(bytes>limits.maxBytes)throw new NovelImportError('RESPONSE_TOO_LARGE', '目标网页超过允许的响应大小。', { status: 413, sourceUrl: url.href });
          chunks.push(Buffer.from(value));
        }
      }finally{await reader.cancel().catch(()=>{});}
    }
    const body=Buffer.concat(chunks,bytes);
    return { status: response.status, headers, body };
  };
}
