import { FIELD_IDS, FIELDS, isField, type Field } from "../../src/arena/match.ts";

export const mapName=(map?:Field)=>map?FIELDS[map].name:"Random map";

export function mapInstruction(map?:Field) {
  return map?`For an outgoing challenge include "map":"${map}" (${mapName(map)}). If an incoming invitation uses a different setting, ask me before accepting. Never send map on accept.`:
    "Leave the map random when sending. Use the invited map when accepting.";
}

export function selectedMap():Field|undefined {
  const value=document.querySelector<HTMLSelectElement>("#challenge-map")?.value;
  return isField(value)?value:undefined;
}

export function mapPicker(selected?:Field) {
  return `<div class="challenge-map">
    <label class="field" for="challenge-map">Battlefield
      <select id="challenge-map" aria-describedby="map-hint">
        <option value="random">Random map</option>
        ${FIELD_IDS.map(id=>`<option value="${id}" ${selected===id?"selected":""}>${mapName(id)}</option>`).join("")}
      </select>
    </label>
    <canvas hidden id="mini-map" width="80" height="80" aria-hidden="true"></canvas>
    <p class="fine" id="map-hint" aria-live="polite"></p>
  </div>`;
}

export function bindMap(draw:(map:Field)=>void,onSelect?:(map?:Field)=>void) {
  const select=document.querySelector<HTMLSelectElement>("#challenge-map");
  if(!select)return;
  const show=()=>{
    const map=selectedMap();
    document.getElementById("map-hint")!.textContent=map?FIELDS[map].hint:"One of three maps is drawn when your rival accepts.";
    document.getElementById("mini-map")!.hidden=!map;
    if(map)draw(map);
    onSelect?.(map);
  };
  select.onchange=show;
  show();
}
