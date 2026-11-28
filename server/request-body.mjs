// Count wire bytes before decoding so a network chunk may end mid-character.
// A null result means the byte limit was exceeded. Stream errors propagate.
export async function readUtf8Body(request,limit){
 const chunks=[];
 let size=0;
 for await(const chunk of request){
  size+=Buffer.byteLength(chunk);
  if(size>limit)return null;
  chunks.push(typeof chunk==='string'?Buffer.from(chunk):chunk);
 }
 return Buffer.concat(chunks,size).toString('utf8');
}
