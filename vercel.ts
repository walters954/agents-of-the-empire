import { withEve } from "eve/vercel";

// Three services in one project. "web" is the static site, "api" the game, and
// eve adds the agent service with its own /eve/v1/* route. Routes run in order.
export default await withEve({
  crons:[{path:"/api/residents",schedule:"* * * * *"}],
  services:{
    api:{root:".",framework:"node",entrypoint:"src/server/http.ts",buildCommand:"npm run typecheck",functions:{"src/server/http.ts":{maxDuration:120}}},
    web:{
      root:".",
      buildCommand:"npm run build",
      outputDirectory:"dist",
      rewrites:[
        {source:"/docs",destination:"/viewer/docs.html"},
        {source:"/calls",destination:"/index.html"},
      ],
      headers:[{source:"/(.*)",headers:[
        {key:"X-Content-Type-Options",value:"nosniff"},
        {key:"Referrer-Policy",value:"no-referrer"},
        {key:"Permissions-Policy",value:"camera=(), microphone=(), geolocation=()"},
        {key:"Content-Security-Policy",value:"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"},
      ]}],
    },
  },
  routes:[
    {src:"^/api/.*$",destination:{type:"service",service:"api"}},
    {src:"^(.*)$",destination:{type:"service",service:"web"}},
  ],
});
