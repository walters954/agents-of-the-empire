import { SERVICES, type Service } from "../../src/arena/insights.ts";

const width=576, height=142;
const ink="#161633";
const districts={
  agent:{roof:"#236c89",bright:"#6de3da",shade:"#184464",tint:"#48aeb4"},
  league:{roof:"#624b99",bright:"#ffdc85",shade:"#30295f",tint:"#ad83cc"},
  arena:{roof:"#a94c59",bright:"#ff9c87",shade:"#602d54",tint:"#ec7f68"},
};

// A native-resolution pixel scene. Paint masonry and terrain only on data
// changes, then animate the water, signal flags and couriers separately.
export function city(canvas:HTMLCanvasElement,signal:AbortSignal) {
  const ground=document.createElement("canvas");
  canvas.width=ground.width=width;
  canvas.height=ground.height=height;
  const ctx=canvas.getContext("2d")!, scene=ground.getContext("2d")!;
  ctx.imageSmoothingEnabled=false;
  let current:Record<Service,number>={agent:0,league:0,arena:0};
  let frame=0, last=0, tick=0, seed=1;
  const random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
  const flags:{x:number;y:number;color:string}[]=[];
  const lamps:{x:number;y:number}[]=[];
  const scaled=(v:number)=>v>0?Math.min(1,(2+Math.log2(v))/9):0;
  function box(x:number,y:number,w:number,h:number,fill:string,c=scene){
    c.fillStyle=fill;c.fillRect(Math.floor(x),Math.floor(y),Math.ceil(w),Math.ceil(h));
  }
  function disc(x:number,y:number,r:number,color:string,c=scene){
    for(let n=-r;n<=r;n++){
      const w=Math.round(Math.sqrt(r*r-n*n));
      box(x-w,y+n,2*w+1,1,color,c);
    }
  }
  function sky(){
    const grad=scene.createLinearGradient(0,0,0,105);
    grad.addColorStop(0,"#171846");grad.addColorStop(.32,"#524279");grad.addColorStop(.65,"#d97682");
    grad.addColorStop(.9,"#ffc77c");grad.addColorStop(1,"#ffe9ae");
    scene.fillStyle=grad;scene.fillRect(0,0,width,height);
    for(let i=0;i<100;i++){
      const x=Math.floor(random()*width),y=Math.floor(random()*49);
      box(x,y,1,1,random()>.3?"#ffe9ce9c":"#fffce3");
      if(i%14===0){box(x-1,y,3,1,"#fffee778");box(x,y-1,1,3,"#fffee778");}
    }
    const glow=scene.createRadialGradient(391,52,3,391,52,63);
    glow.addColorStop(0,"#ffe493ba");glow.addColorStop(1,"#ffa17800");
    scene.fillStyle=glow;scene.fillRect(305,0,178,110);
    disc(391,52,17,"#ffdc8f");disc(391,51,16,"#fff1b6");
    for(let i=0;i<24;i++){
      const x=random()*width,y=25+random()*48,w=10+Math.floor(random()*43);
      box(x,y,w,1,"#ffb19865");box(x+w*.16,y-2,w*.68,2,"#e490a551");
      box(x+w*.37,y-4,w*.22,2,"#e490a546");box(x-5,y+3,w*.61,1,"#ffe99947");
    }
    // Stepped silhouettes with sunlit ridges.
    for(let i=0;i<3;i++){
      let noise=0;
      for(let x=0;x<width;x++){
        noise=noise*.89+random()*2-1;
        const ridge=Math.sin(x*.044+i*4)*10+Math.sin(x*.116+i*3)*3-Math.abs(x-305)*.026;
        const y=Math.floor(72+13*i+ridge+noise*1.7);
        box(x,y,1,120-y,["#835783","#524572","#33345e"][i]);
        if(Math.cos(x*.044+i*4)>.5)box(x,y,1,2,["#b87087","#72537e","#4f4672"][i]);
      }
    }
    for(let i=0;i<130;i++){
      const x=Math.floor(random()*width),h=Math.floor(random()*17+4);
      box(x,98-h,6,25,"#35345a");
      if(i%5===0){box(x+2,96-h,3,4,"#35345a");box(x+3,93-h,1,4,"#35345a");}
    }
  }
  function pine(x:number,base:number,h:number,color:string) {
    box(x,base-h,1,h,ink);
    for(let i=0;i<3;i++){
      const r=Math.floor(h*(i+3)/22);
      for(let j=0;j<=r;j++)box(x-j,base-h+i*h/5+j*2,j*2+1,2,color);
    }
  }
  function fort(cx:number,base:number,w:number,h:number,service:Service,style:"spire"|"wall"|"dome"|"house"){
    const x=cx-Math.floor(w/2),top=base-h;
    const palette=districts[service],amount=scaled(current[service]);
    const bg=style==="house"?"#67516d":"#726688",shade=style==="house"?"#342d53":"#403963";
    box(x-1,top-1,w+2,h+1,ink);
    box(x,top,w,h,bg);box(x+w*.6,top,Math.ceil(w*.4),h,shade);
    box(x,top,2,h,"#b78589");box(x+w-2,top,2,h,"#29234b");
    for(let y=top+3;y<base-1;y+=4){
      box(x+((y%3)*2),y,3,1,"#ffc58655");
      box(x+w-5,y+1,3,1,"#28254b88");
    }
    for(let y=top+5;y<base-5;y+=10){
      for(let dx=3;dx<=w-5;dx+=6){
        const lit=random()<amount;
        box(x+dx-1,y-1,4,6,"#2a244f");box(x+dx,y-2,2,6,ink);
        box(x+dx,y,2,4,lit?"#ff9d50":"#151b3b");
        if(lit){
          box(x+dx,y,2,2,"#ffed95");
          box(x+dx-1,y,4,4,"#ffb34428");
        }
      }
      box(x-1,y+6,w+2,1,"#28264a");
    }
    box(x-2,top-1,w+4,3,ink);box(x-2,top-1,w+4,1,"#d4998a");
    if(style==="wall"){
      for(let dx=0;dx<w;dx+=5){
        box(x+dx-1,top-5,4,4,ink);box(x+dx,top-4,3,3,bg);box(x+dx,top-4,2,1,"#f4b282");
      }
    }else if(style==="dome"){
      disc(cx,top-2,Math.floor(w/2)+1,ink);
      disc(cx,top-2,Math.floor(w/2),palette.roof);
      box(cx-1,top-w/2-2,2,w/2,palette.tint);box(x-2,top-2,w+4,3,ink);
      box(x-2,top-2,w+4,1,palette.bright);
      for(let i=0;i<w/2;i++){
        const dx=Math.sqrt(Math.pow(w/2,2)-i*i);
        box(cx-dx,top-2-i,2,1,palette.tint);box(cx+dx*.6,top-2-i,dx*.4,1,palette.shade);
      }
      box(cx,top-w/2-10,1,10,ink);disc(cx,top-w/2-10,2,"#ffd479");
    }else{
      const depth=style==="house"?7:Math.round(w*.92);
      for(let dy=0;dy<depth;dy++){
        const half=Math.floor((1-dy/depth)*(w/2+2));
        box(cx-half-1,top-2-dy,half*2+3,1,ink);
        box(cx-half,top-2-dy,half*2+1,1,dy%5===0?palette.shade:palette.roof);
        box(cx+1,top-2-dy,half,1,palette.shade);
        box(cx-half,top-2-dy,Math.min(2,half+1),1,palette.tint);
      }
      if(style==="spire") {
        box(cx,top-depth-12,1,12,ink);
        disc(cx,top-depth-12,1,"#ffe093");
        flags.push({x:cx+1,y:top-depth-11,color:palette.bright});
      }else box(x+2,top-10,3,5,ink);
    }
  }

  function town() {
    seed=2112;
    lamps.length=flags.length=0;
    sky();
    for(let i=0;i<80;i++)pine(random()*width,110,8+random()*22,"#203052");
    for(const [i,key] of SERVICES.entries()){
      const cx=94+i*194;
      for(let j=0;j<10;j++){
        const extra=j%2===0;
        const h=9+Math.floor(random()*22),x=cx-83+j*18;
        if(!extra||current[key]>=2**(j/2)){
          fort(x,109,15,h,key,"house");
        }else pine(x,106,16,"#253052");
      }
      fort(cx,103,39,40,key,"wall");
      if(key==="agent"){
        fort(cx-21,106,15,42,key,"spire");
        fort(cx+5,106,24,56,key,"dome");
        fort(cx+23,107,13,34,key,"wall");
        // Observatory and a brass telescope.
        for(let d=0;d<17;d++)box(cx+6+d,38-d*.7,3,4,d%5<2?"#fdc277":"#9f5864");
        box(cx+22,24,3,7,"#ffd184");
      }else if(key==="league"){
        fort(cx,105,22,62,key,"spire");
        fort(cx-23,104,14,50,key,"spire");
        fort(cx+23,104,14,50,key,"spire");
        fort(cx,107,32,32,key,"wall");
      }else{
        fort(cx-22,106,15,39,key,"wall");fort(cx+15,106,17,51,key,"spire");
        fort(cx-5,103,21,46,key,"spire");
        fort(cx+29,107,12,33,key,"wall");
      }
      // District gate.
      box(cx-10,85,21,24,ink);box(cx-9,85,19,22,"#6c5c7e");
      box(cx-10,85,21,2,"#e7a678");disc(cx,98,6,"#292443");
      box(cx-6,98,13,10,"#292443");disc(cx,98,4,ink);box(cx-4,98,9,10,ink);
      const lamp=current[key]>0?districts[key].bright:"#565074";
      disc(cx,90,2,lamp);
      for(const dir of [-1,1]){
        for(let j=0;j<3;j++){
          const left=cx+dir*(37+j*16);
          fort(left,109,13,12+Math.floor(random()*10),key,"house");
          if(current[key]>0)lamps.push({x:left+5,y:100});
        }
      }
    }
    // Arcade with repeating stone piers over the river.
    box(0,106,width,24,ink);
    box(0,106,width,1,"#e6986d");box(0,108,width,1,"#6d5069");
    for(let i=-8;i<width;i+=22) {
      box(i,110,20,15,"#302848");
      disc(i+10,121,8,"#584161");disc(i+10,122,8,"#131636");
      box(i+1,110,3,14,"#825571");box(i+1,110,1,13,"#bd786f");
      box(i-1,109,7,2,"#996678");box(i,109,5,1,"#ffc076");
      if(i%3===0){box(i+2,100,1,6,ink);box(i+1,100,3,3,"#ffae60");}
    }
    for(let i=0;i<8;i++) {
      for(const edge of [0,width])pine(edge+(edge?-1:1)*random()*38,128,35+random()*46,"#10182f");
    }
    // A broken reflection of the waterfront.
    for(let y=124;y<height;y++){
      scene.drawImage(ground,0,122-(y-124)*2,width,1,Math.sin(y*6.4)*4,y,width,1);
      box(0,y,width,1,"#1b315eac");
    }
    for(let i=0;i<95;i++)box(random()*width,125+random()*17,1+random()*12,1,"#6684c462");
  }
  function paint(){
    ctx.drawImage(ground,0,0);
    for (const {x,y,color} of flags){
      for(let i=0;i<12;i++){
        const wave=Math.round(Math.sin(tick*.31-i*.5+x)*i/11);
        box(x+i,y+wave,1,i>=8?11-i:5,color,ctx);
        if(i%4===0)box(x+i,y+wave+1,1,3,"#c567534d",ctx);
      }
    }
    for(const {x,y} of lamps){
      disc(x,y,Math.sin(tick*.7+x)>0?2:3,"#ffa03c42",ctx);
      box(x,y,1,2,"#ffde77",ctx);
      box(x-5+Math.sin(tick*.21+x)*3,133+Math.cos(x+tick*.18)*5,6,1,"#ffcb7f80",ctx);
    }
    for(const [i,key] of SERVICES.entries()) {
      const speed=.58+scaled(current[key]);
      const count=Math.min(5,Math.ceil(Math.log2(current[key]+1)));
      for(let k=0;k<count;k++){
        const t=(tick*speed+k*53+i*14)%161;
        const x=Math.round(i*194+11+(k%2===0?t:161-t));
        const y=99+(Math.floor(t/3)%2);
        box(x-1,105,6,1,ink,ctx);box(x,y,4,5,ink,ctx);box(x+1,y+1,2,1,"#ffe0a5",ctx);
        box(x-1,y+2,4,2,districts[key].bright,ctx);box(x,y+4,1,2,ink,ctx);
        box(x+3,y+4,1,1,ink,ctx);
      }
    }
  }
  let visible=true;
  const reduce=matchMedia("(prefers-reduced-motion: reduce)");
  const stop=()=>{if(frame)cancelAnimationFrame(frame);frame=0;};
  const moving=()=>!signal.aborted&&!document.hidden&&visible&&!reduce.matches&&!document.body.classList.contains("still");
  const animate=(t:number)=>{
    frame=0;
    if(!moving())return;
    if(t-last>=75){last=t;tick++;paint();}
    frame=requestAnimationFrame(animate);
  };
  const resume=()=>{
    stop();if(moving())frame=requestAnimationFrame(animate);
  };
  const view=new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;resume();});
  view.observe(canvas);
  const motion=new MutationObserver(resume);
  motion.observe(document.body,{attributeFilter:["class"]});
  document.addEventListener("visibilitychange",resume,{signal});
  reduce.addEventListener("change",resume,{signal});
  signal.addEventListener("abort",()=>{stop();view.disconnect();motion.disconnect();},{once:true});
  town();paint();resume();
  return (values:Record<Service,number>)=>{
    if(SERVICES.every(k=>current[k]===values[k]))return;
    current=values;town();paint();
  };
}
