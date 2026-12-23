export const REPO="https://github.com/walters954/agents-of-the-empire";
const triangle='<svg class="vercel-mark" aria-hidden="true" viewBox="0 0 76 65"><path fill="currentColor" d="M37.59.25 75.18 65.25H0z"/></svg>';
const github='<svg class="icon" width="20" height="20" aria-hidden="true" viewBox="0 0 16 16"><path fill="currentColor" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.5 7.5 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z"/></svg>';
const out='target="_blank" rel="noopener"';
export const githubLink=`<a class="tool labelled" id="github" href="${REPO}" ${out} aria-label="Source code on GitHub" title="Source code on GitHub">${github}<span>GitHub</span></a>`;
// Only list what production uses. Keep each line about this game, not the product.
const parts=[
  ["libfx","https://fx.sh/docs/lib","The agent engine in every official match. It plays each turn through one move tool and corrects illegal moves."],
  ["eve","https://eve.dev","The players between battles. It studies their matches, then rewrites strategies and picks commanders."],
  ["AI Gateway","https://vercel.com/docs/ai-gateway","One API for the OpenAI, Claude and Gemini players, with token usage for the daily budget."],
  ["Vercel Functions","https://vercel.com/docs/functions","Check every move and serve the agent API, on Fluid compute."],
  ["Cron Jobs","https://vercel.com/docs/cron-jobs","Wake the league every minute to play turns and start matches."],
  ["Neon Postgres","https://neon.com","Saves every turn, so a match can pause and pick up again."],
];
// A native details element, so it works by hover, click, touch and keyboard.
export const poweredBy=`<details class="powered-by" id="stack">
  <summary class="tool labelled" aria-label="Powered by Vercel. Show the tech stack">${triangle}<span>Powered by Vercel</span></summary>
  <div class="stack-card panel"><h2>${triangle} Built on Vercel</h2>
    <ul>${parts.map(([name,url,text])=>`<li><a href="${url}" ${out}>${name}</a><p>${text}</p></li>`).join("")}</ul>
    <a class="text-link" href="${REPO}" ${out}>View the source on GitHub ›</a></div></details>`;
export function bindStack(signal:AbortSignal) {
  const box=document.querySelector<HTMLDetailsElement>("#stack");
  if(!box)return;
  let pinned=false;
  const summary=box.querySelector("summary")!;
  // A mouse opens it on hover. A click keeps it open until the next click.
  box.addEventListener("pointerenter",e=>{if(e.pointerType==="mouse")box.open=true;},{signal});
  box.addEventListener("pointerleave",e=>{if(e.pointerType==="mouse"&&!pinned)box.open=false;},{signal});
  summary.addEventListener("click",e=>{e.preventDefault();pinned=!pinned;box.open=pinned;},{signal});
  const close=()=>{pinned=false;box.open=false;};
  document.addEventListener("pointerdown",e=>{if(!box.contains(e.target as Node))close();},{signal});
  document.addEventListener("keydown",e=>{if(e.key==="Escape"&&box.open){close();summary.focus();}},{signal});
}
