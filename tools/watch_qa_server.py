"""Local-only real MediaPipe/WebGL regression harness; assets never leave localhost."""
import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

PAGE = r"""<!doctype html><meta charset="utf-8"><title>Watch local regression</title>
<script type="importmap">{"imports":{"three":"/static/vendor/three/build/three.module.js","three/addons/":"/static/vendor/three/examples/jsm/"}}</script>
<style>body{background:#131922;color:#eee;font:14px system-ui}canvas{width:640px;height:480px;max-width:95vw}pre{white-space:pre-wrap}</style>
<h3>Local frame replay · real inference / WebGL</h3>
<canvas id="view" width="640" height="480"></canvas><canvas id="mask"></canvas><pre id="result">Loading…</pre>
<script type="module">
import {createWatchTryOn} from "/static/watch-vto/watch-engine.js?v=24";
const canvas=document.querySelector("#view"), output=document.querySelector("#result");
const source=document.createElement("canvas"), ctx=source.getContext("2d");
const image=new Image(); image.src="/qa-image"; await image.decode();
source.width=image.naturalWidth;source.height=image.naturalHeight;ctx.drawImage(image,0,0);
const stream=source.captureStream(15);
// Only this localhost harness substitutes prerecorded frames for a physical camera.
Object.defineProperty(navigator.mediaDevices,"getUserMedia",{value:async()=>stream});
window.qa={frames:0,errors:[],warnings:[]};
window.addEventListener("error",e=>qa.errors.push(e.message));
canvas.addEventListener("watch-warning",e=>qa.warnings.push(e.detail.message));
canvas.addEventListener("watch-status",e=>{qa.status=e.detail;});
canvas.addEventListener("watch-debug-frame",({detail:d})=>{
  qa.frames++;qa.hands=d.hands;qa.contour=d.contour;qa.visible=d.visible;qa.anchor=d.anchor;qa.scale=d.scale;
  if(d.skin){
    const {width:w,height:h,data}=d.skin,m=document.querySelector("#mask");
    m.width=w;m.height=h;const c=m.getContext("2d"),pixels=c.createImageData(w,h);
    let count=0;for(let i=0;i<data.length;i++){pixels.data[i*4]=data[i];pixels.data[i*4+1]=data[i];pixels.data[i*4+2]=data[i];pixels.data[i*4+3]=255;if(data[i])count++;}
    c.putImageData(pixels,0,0);qa.skin={width:w,height:h,coverage:count/data.length};
    if(d.contour){c.strokeStyle="red";c.lineWidth=2;c.beginPath();c.arc(...d.contour.center,5,0,7);c.stroke();}
  }
  output.textContent=JSON.stringify(qa,null,2);
});
try{
  const engine=await createWatchTryOn(canvas);window.qaEngine=engine;
  const model=await fetch("/qa-model").then(r=>r.arrayBuffer());
  qa.model=await engine.setModel(model);engine.setOptions({debugFrames:true});
  await engine.startCamera();qa.started=true;
  // Force new stream frames without moving the prerecorded subject.
  setInterval(()=>ctx.drawImage(image,0,0),67);
}catch(e){qa.errors.push(e.stack||e.message);output.textContent=JSON.stringify(qa,null,2);}
</script>"""


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, root, image, model, **kwargs):
        self.image, self.model = image, model
        super().__init__(*args, directory=str(root), **kwargs)

    def do_GET(self):
        route = self.path.split("?", 1)[0]
        if route == "/qa":
            body = PAGE.encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        elif route in ("/qa-image", "/qa-model"):
            path = self.image if route == "/qa-image" else self.model
            self.send_response(200)
            self.send_header("Content-Type", "image/png" if route == "/qa-image" else "model/gltf-binary")
            self.send_header("Content-Length", str(path.stat().st_size))
            self.end_headers()
            with path.open("rb") as source:
                import shutil
                shutil.copyfileobj(source, self.wfile)
        else:
            super().do_GET()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--image", type=Path, required=True)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--port", type=int, default=8078)
    args = parser.parse_args()
    assert args.image.is_file() and args.model.is_file()
    handler = partial(Handler, root=Path(__file__).resolve().parents[1] / "app",
                      image=args.image, model=args.model)
    print(f"Local regression: http://127.0.0.1:{args.port}/qa", flush=True)
    ThreadingHTTPServer(("127.0.0.1", args.port), handler).serve_forever()
