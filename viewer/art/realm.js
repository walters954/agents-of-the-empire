// 20 x 20 pixel battlefield sprites for the web game. Paint once per palette,
// then blit on movement. Team colours run from highlights to deep shadow.
import { PIXEL } from "./pixel.js";

const palettes = {
  A: { L: "#a4edff", T: "#478aff", t: "#294cc9", D: "#1a287c" },
  B: { L: "#ffbb89", T: "#ff5c51", t: "#cb2d44", D: "#812244" },
};
const base = {
  k:"#15152a", b:"#533040", r:"#803f31", o:"#ae5d2f", w:"#ca8040", y:"#f2a638", g:"#ffcf4b", e:"#fff8b2",
  M:"#514962", m:"#77738a", s:"#a5a1b0", S:"#d9d7cc", W:"#fff8de", a:"#fcc886", f:"#da874f",
  H:"#39583b", h:"#6d993f", i:"#99c656",
};
const canvas = (size) => {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  return c;
};
const frames = new Map();

function paint(name, team, phase=0, flash=false) {
  const key = `${name}:${team}:${phase}:${flash}`;
  if (frames.has(key)) return frames.get(key);
  const c = canvas(20), g = c.getContext("2d"), colors = { ...base, ...palettes[team] };
  const rect = (ch, x, y, w=1, h=1) => {
    g.fillStyle = flash && ch !== "k" ? "#fff6df" : colors[ch];
    g.fillRect(x, y, w, h);
  };
  const row = (x, y, str) => {
    for (let i=0;i<str.length;i++) if (str[i] !== ".") rect(str[i],x+i,y);
  };
  const rows = (x,y,...lines) => lines.forEach((line,i) => row(x,y+i,line));
  if (name === "worker") {
    const lift = phase === 1 ? -1 : 0;
    rows(4,14,
      "kbbbbbbbk",
      "kbrk.krrk",
      phase ? "kkbk..kbkk" : ".kbkk.kbkk",
      phase ? "kkkk..kkkk" : ".kkkk.kkkk");
    rows(11,5+lift,
      "....kkk.",
      "...kWSSk",
      "..kkkSskk",
      "..kwk.kmk",
      ".kwk...kk",
      ".kwk....",
      "kwk.....",
      "kwk.....");
    rows(1,2+lift,
      "......kkkkk.....",
      ".....keggggk....",
      "....kegggygyk...",
      "....kyyyyoyyk...",
      "..kkgegggggggkk.",
      ".kgyyyyyooyyyyyk",
      "..kkkbbwwffakk..",
      "....krbaaakak...",
      "....kbfaafaak...",
      "...kTkkfffkkk...",
      "..kTLTTTTttkak..",
      "..kTtDyytttkfk..",
      "..kakkDtkggkk...",
      "...kkrrrrrrk....");
  } else if (name === "soldier") {
    rows(3,14, "kkbbbbbkkk","kmmkk.kmmk", phase ? "kSMk...kSMk" : ".kSMk.kSMk",
      phase ? "kkkk...kkkk" : ".kkkk.kkkk");
    rows(13,3, "...kk","..kWk","..kSk","..kSk",".kWSk",".kSmk",".kSmk","kkgkk","kgogk","kwkk.","kkk..");
    rows(1,0,
      "..kkkkkkk.......",
      ".kLLTTTTTk......",
      "kTTttTtTTkkkk...",
      "ktDkkktkWWSssk..",
      "kDk..kkWSssmmMk.",
      "kk..kMWSSsggssk.",
      "....ksgggyyyogk.",
      "....kMmmkkkkkkk.",
      "....kMssmkkLLk..",
      "...kDtMMsmkykk..",
      "..kTTtkgMmmkk...",
      ".kTLLTTkTTtgk...",
      "kgggggykTttkSk..",
      "kgTTggykbbbkMk..",
      "kgTLTgykoyykk...",
      ".kyTtyktTtDk....",
      "..kyyk.kkkk.....",
      "...kk...........");
  } else if (name === "hq") {
    rect("k",9,0,2,8);
    rect("y",9,0);
    rect("o",9,1,1,6);
    rows(10,0, phase ? "kkkkk.." : "kkkkkk.",
      phase ? "kLTTTkk" : "kLTTTTk", phase ? "kTTTttk" : "kTTTtDk", phase ? "kkttDkk" : "kkttDkk",
      phase ? ".kkkk.." : ".kkk...");
    rows(5,5,
      "kkk.kk.kkk",
      "kWkkSSkkSk",
      "kSSssSsSmk",
      "kmmsmmmMMk",
      "kskTgTksMk",
      "kSkTgTkmMk",
      "ksktttkMmk",
      "kmMkkkmmMk");
    rows(2,11,
      "kkkkkkkkkkkkkkkk",
      "ksSSSsSSSSsSSsmk",
      "kssmmMkkkkMmmsMk",
      "kMMsmkroogkssmmk",
      "kmsSmkwowoksmmMk",
      "kmmMskwoyrkmMmMk",
      "kkkkkkkkkkkkkkkk");
    for (const x of [0,13]) {
      rows(x,6,
        "kkk.kkk","kWkkkSk","kSSssmk","ksmssMk",".kmmMk.",".kWssk.",
        ".kskmk.",".ksymk.",".kmMMk.",".kSsmk.","kssmmmk","kkkkkkk");
    }
  } else if (name === "barracks") {
    rows(0,2,
      ".........kk.........",
      "........kgtk...kkk..",
      ".......kggttk..kmk..",
      "......kLTTTttkkkmk..",
      ".....kLTTTTTttkkmk..",
      "....kLTTTTTTTttkkk..",
      "...kLLtttttttttttk..",
      "..kTTTTTTTTTTTttttk.",
      ".kDtttttttttttttDDk.",
      ".kkkkkkkkkkkkkkkkkk.",
      "..koywwooggowwywrk..",
      "..korkkrkykrkkrrrk..",
      "..kwkgekrrrkgekrrk..",
      "..korkkrokkokkorbk..",
      "..kwworkkbbkkrrrbk..",
      "..kmsmrkrowwkrmsMk..",
      "..kkkkkkkkkkkkkkkk..");
  } else if (name === "wall") {
    rows(0,2,
      ".......kkkkk........",
      "......kSSWWsk.......",
      ".....kSssssmmk......",
      ".....kSssmmMMk......",
      "....kSssmmMMMk......",
      "....kssmmMMMkkkk....",
      "...kSssmmMMkWSsmk...",
      "..kkksmMMMksSssmmk..",
      ".kWsskkMMkSssmmMMk..",
      ".ksssmMkMkssmmmMMk..",
      "kSsmmMMkkssmmmMMMk..",
      "ksmmMMMkssmmmMMMbbk.",
      "kmmmMMMkmmmMMMbbbkk.",
      ".kMkkMkkMMMkMkkkki..",
      "..hhhkkkhkkkkhihh...",
      ".i.hhHHHHHHHHHh.....");
  } else if (name === "ore") {
    rows(1,1,
      ".........k........",
      "........kek.......",
      ".......kegyk......",
      ".......kegyk..k...",
      "......keggyokkgk..",
      "...k..keggyokeyk..",
      "..kgkkkggyyokgyyk.",
      ".kegykggyyyokgyok.",
      ".kggykggyyyokyyok.",
      ".kygyokgyyokgyokk.",
      "..kyyokyyooyookk..",
      ".kkkkookokkkkkkk..",
      "kssmmkkkkkssmmMMk.",
      ".kMmMkSmmMkkMMkk..",
      "..kkkhkkkkhhkk....");
    if (phase) { rect("W",9,2,1,5); rect("e",7,4,5); }
  }
  frames.set(key,c);
  return c;
}

function stamp(g, img, x, y, cell, flip=false) {
  g.save();
  g.translate(Math.round(x) + (flip ? cell : 0), Math.round(y));
  if (flip) g.scale(-1,1);
  g.imageSmoothingEnabled = false;
  g.drawImage(img,0,0,cell,cell);
  g.restore();
}
function shadow(g,x,y,c,spread=.6) {
  g.fillStyle = "#15182f55";
  g.fillRect(x+c*(1-spread)/2, y+c*.78, c*spread, c*.12);
  g.fillRect(x+c*(1-spread)/2+c*.08, y+c*.73, c*(spread-.16), c*.2);
}
const themes = {
  valley: ["#679653","#6e9e55","#527e4a","#83ad56","#9bbb5b","#385a42","#618c4e"],
  pass: ["#538976","#5b9379","#467063","#75a273","#a2c377","#37595a","#507f70"],
  reach: ["#ad7747","#ba844c","#995c43","#cb9952","#e7ad58","#764242","#a57348"],
};
function landscape(field, n) {
  const key = `landscape:${field}:${n}`;
  if (frames.has(key)) return frames.get(key);
  const c = canvas(n*20), g = c.getContext("2d");
  const pal = themes[field] || themes.valley;
  let seed = 5931;
  function random(n) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor(seed/4294967296*n); }
  const dot = (color,x,y,w=1,h=1) => { g.fillStyle=color; g.fillRect(x,y,w,h); };
  for (let x=0;x<n;x++) for (let y=0;y<n;y++) {
    const cx=x*20, cy=y*20;
    dot(pal[(x+y)%2],cx,cy,20,20);
    // Small patches in the turf and occasional clusters of grass or flowers.
    for (let k=0;k<12;k++) {
      const ox = cx + random(18), oy = cy + random(19);
      const tone = pal[random(2) ? 6 : 3];
      dot(tone, ox,oy,1+random(2));
      if (random(3)===0) dot(tone, ox+1,oy+1);
    }
    const blades=random(4);
    for (let k=0;k<blades;k++) {
      const ox=cx+random(16)+1, oy=cy+random(15)+3;
      dot(pal[2],ox,oy,3);
      dot(pal[4],ox,oy-1);
      dot(pal[3],ox+2,oy-2,1,2);
      if (!random(12)) dot(random(3)===0 ? "#ffb584" : "#fff0bc",ox+1,oy-2);
    }
  }
  frames.set(key,c);
  return c;
}

export const REALM = {
  ...PIXEL,
  name: "realm",
  ground(g,n,cell,field="valley") {
    g.imageSmoothingEnabled = false;
    g.drawImage(landscape(field,n),0,0,cell*n,cell*n);
  },
  wall(g,w,cell) {
    shadow(g,w.x*cell,w.y*cell,cell,.86);
    stamp(g,paint("wall","A"),w.x*cell,w.y*cell,cell);
  },
  ore(g,o,cell,time=0) {
    const x = o.x*cell,y = o.y*cell;
    shadow(g,x,y,cell,.74);
    stamp(g,paint("ore","A",Number(Math.floor(time/300+o.x+o.y*3)%7 === 0)),x,y+cell*.04,cell);
  },
  building(g,b,cell,{ shake=0,alpha=1,hpFrac=1,time=0 }={}) {
    const x=b.x*cell+shake, y=b.y*cell, px=cell/20;
    g.save(); g.globalAlpha*=alpha;
    shadow(g,x,y,cell,.88);
    stamp(g,paint(b.kind,b.owner,Math.floor(time/420)%2),x,y,cell);
    if (hpFrac < .6) {
      g.fillStyle="#292039";
      for (const [a,c] of [[4,9],[5,10],[5,11],[4,12],[13,9],[12,10]]) g.fillRect(x+a*px,y+c*px,px,px);
    }
    if (hpFrac < .3) {
      for(let k=0;k<4;k++) {
        const a = (time/650+k*.25)%1;
        g.fillStyle = a<.25 ? "#ff7038" : a<.5 ? "#ffbe44" : "#4e4963aa";
        g.fillRect(x+px*(13+Math.round(Math.sin(a*6))),y+(8-Math.floor(a*11))*px,px*2,px*2);
      }
    }
    g.restore();
  },
  unit(g,kind,team,x,y,cell,{ flash=false,step=0,alpha=1,face=0 }={}) {
    g.save(); g.globalAlpha *= alpha;
    shadow(g,x,y,cell,.62);
    stamp(g,paint(kind,team,step%2,flash),x,y,cell,face ? face<0 : team==="B");
    g.restore();
  },
  bar(g,x,y,c,frac,team) {
    g.fillStyle="#0e142a"; g.fillRect(x+c*.16, y+c*.875, c*.68, c*.11);
    g.fillStyle=frac <= .3 ? "#ffc55b" : team==="B" ? "#ff7774" : "#73caff";
    g.fillRect(x+c*.19, y+c*.9, c*.62*Math.max(0,frac), c*.055);
  },
};
