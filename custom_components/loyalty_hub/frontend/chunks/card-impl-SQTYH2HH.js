import{K as k,L as $,M as W,N as X,O as Z,Q as J,U as Q,V as Y,g as y,i as F,j as P,k as w,w as q}from"./chunk-6S6IUHOY.js";import{$a as f,F as S,G as z,Ga as A,I as U,Ia as R,Na as B,Xa as j,Ya as D,_a as V,a as M,b as a,bb as K,e as u,g as T,ga as v,h as O,i as c,k as G,r as x,u as E,v as I,wa as N}from"./chunk-SSXLAHES.js";import{a as d}from"./chunk-LO2NM3CE.js";var H=["auto","all","favorites","nearby"],se=[...H,"manual"],L=h=>`loyalty_hub:card_mode:${h??""}:${typeof location<"u"?location.pathname:""}`;function re(h){try{let p=localStorage.getItem(L(h));return H.includes(p)?p:null}catch{return null}}function ie(h,p){try{localStorage.setItem(L(h),p)}catch{}}var ee=h=>`loyalty_hub:card_manual:${h??""}:${typeof location<"u"?location.pathname:""}`;function ae(h){try{let p=localStorage.getItem(ee(h));return p==="1"?!0:p==="0"?!1:null}catch{return null}}function oe(h,p){try{localStorage.setItem(ee(h),p?"1":"0")}catch{}}var C="/loyalty-hub";function ne(h){let p=new Set,e=h.user?.id;if(!e)return p;let t=Object.values(h.states).filter(s=>s.entity_id.startsWith("person.")&&s.attributes?.user_id===e);for(let s of t)for(let i of Object.values(h.states)){if(!i.entity_id.startsWith("zone.")||i.entity_id==="zone.home")continue;let b=i.attributes?.friendly_name===s.state,_=Array.isArray(i.attributes?.persons)&&i.attributes.persons.includes(s.entity_id);(b||_)&&p.add(i.entity_id)}return p}var n=class extends T{constructor(){super(...arguments);this._config={type:"custom:loyalty-hub-card",mode:"auto",max_items:6,show_selector:!0};this._chosen=void 0;this._manualChosen=void 0;this._reorderOpen=!1;this._reorderBusy=!1;this._cards=[];this._loaded=!1;this._error="";this._open=null;this._openGroup=null;this._prefs=null;this._nearIds=new Set;this._busy=!1;this._cashier=!1;this._toast="";this._toastError=!1;this._auto=new Q(()=>this._autoMarkUsed());this._unobserve=null;this._observedFor=null;this._unsub=null;this._subscribing=!1;this._initialized=!1;this._batcher=new I(()=>this.hass,()=>this._cards,e=>this._setCards(e),e=>{this._error=v(e)})}setConfig(e){if(!e)throw new Error("Invalid configuration");let t=e.mode??"auto";if(!se.includes(t))throw new Error(`Invalid mode: ${t}`);let s=Number(e.max_items??6);this._config={...e,mode:t,max_items:Number.isFinite(s)&&s>0?Math.floor(s):6,show_selector:e.show_selector!==!1}}getCardSize(){let e=Math.min(this._visible().length||1,this._config.max_items??6);return 1+Math.ceil(e/2)*2}connectedCallback(){super.connectedCallback(),this._initialized&&(this._batcher.push(null),this._subscribe()),this._auto.attach()}disconnectedCallback(){super.disconnectedCallback();let e=this._unsub;this._unsub=null,e&&Promise.resolve().then(e).catch(()=>{}),this._batcher.cancel(),clearTimeout(this._toastTimer),this._auto.detach(),this._stopObserving()}updated(){this._auto.setDelay(q(this._prefs));let e=this._open?.id??null;if(e!==this._observedFor&&(this._stopObserving(),this._auto.reset(),this._observedFor=e,!e&&this._cashier&&(this._cashier=!1)),e&&!this._unobserve){let t=this.renderRoot.querySelector(".barcode-box");t&&(this._unobserve=Y(t,s=>this._auto.setVisible("dialog",s)))}this._auto.setVisible("cashier",this._cashier)}_stopObserving(){this._unobserve?.(),this._unobserve=null,this._auto.setVisible("dialog",!1)}_showToast(e,t=!1){this._toast=e,this._toastError=t,clearTimeout(this._toastTimer),this._toastTimer=window.setTimeout(()=>{this._toast=""},3e3)}async _autoMarkUsed(){let e=this._open?.id;if(!(!e||this._open?.admin_view))try{let t=this._open?.use_count,s=await x(this.hass,e);this._open?.id===e&&(this._open=s),s.use_count!==t&&this._showToast(f(this.hass)("tiles_auto_used"))}catch{}}willUpdate(e){this._chosen===void 0&&this.hass?.user&&(this._chosen=re(this.hass.user.id)),this._manualChosen===void 0&&this.hass?.user&&(this._manualChosen=ae(this.hass.user.id)),e.has("hass")&&this.hass&&!this._initialized&&(this._initialized=!0,this._load(),this._subscribe())}async _subscribe(){if(!(this._unsub||this._subscribing||!this.hass||!this.isConnected)){this._subscribing=!0;try{let e=await E(this.hass,t=>this._batcher.push(t),void 0,void 0,{onNearby:()=>this._loadNearby()});this.isConnected?this._unsub=e:await e()}catch{}finally{this._subscribing=!1}}}_setCards(e){this._cards=e,this._error="",this._open&&(this._open=this._cards.find(t=>t.id===this._open?.id)??null)}async _load(){S(this.hass).then(e=>{this._prefs=e},()=>{}),this._loadNearby();try{this._setCards(await G(this.hass)),N(this.hass.user?.id).catch(()=>{})}catch(e){this._error=v(e)}finally{this._loaded=!0}}get _mode(){let e=this._config.mode??"auto",t=e==="manual"?"auto":e;return this._config.show_selector===!1?t:this._chosen??t}get _manual(){let e=this._config.mode==="manual";return this._config.show_selector===!1?e:this._manualChosen??e}_setManual(e){this._manualChosen=e,oe(this.hass?.user?.id,e)}async _saveOrder(e){let t=W(e,$(this._cards,this._prefs,this.hass?.user?.id));this._reorderBusy=!0;try{this._prefs=await z(this.hass,{manual_order:t}),this._reorderOpen=!1}catch(s){this._showToast(f(this.hass)("error_generic",{msg:v(s)}),!0)}finally{this._reorderBusy=!1}}_reorderItems(){return $(this._cards,this._prefs,this.hass?.user?.id).active.map(e=>({key:e.key,label:e.name||e.cards[0].name,color:e.cards[0].color,count:e.cards.length}))}_setMode(e){this._chosen=e,ie(this.hass?.user?.id,e)}_isNear(){if(!this.hass)return()=>!1;let e=ne(this.hass),t=this._prefs?.nearby===!1?new Set:this._nearIds;return s=>t.has(s.id)||(s.zones??[]).some(i=>e.has(i))}async _loadNearby(){if(this.hass)try{this._nearIds=new Set(await U(this.hass))}catch{}}_matcher(){let e=this._mode;return e==="favorites"?t=>t.favorite:e==="nearby"?this._isNear():()=>!0}_visibleGroups(){if(this._manual){let l=this.hass?.user?.id;return $(this._cards,this._prefs,l).active.map(r=>({group:r,first:w(r,{userId:l,hass:this.hass})})).slice(0,this._config.max_items??6)}let e=this._matcher(),t=this._mode,s=this._cards.filter(l=>!l.admin_view),i=this._prefs?.list_order==="manual",b=t==="auto"?X(s,this._prefs,i):k(s),_=y(b,this._prefs,this.hass?.user?.id);if(t==="auto"){let l=Z(_.map(r=>({group:r})),this._isNear());_=[...l.near,...l.favs,...l.rest].map(r=>r.group)}let m=[];for(let l of _){let r=l.cards.filter(e);if(!r.length)continue;let g=t==="all"||t==="auto"||r.length>1?w(l,{userId:this.hass?.user?.id,hass:this.hass}):r[0];m.push({group:l,first:r.includes(g)?g:r[0]})}return m.slice(0,this._config.max_items??6)}_visible(){return this._visibleGroups().map(e=>e.first)}get _openTabs(){let e=this._open;if(!e||!this._openGroup)return[];let t=y(k(this._cards.filter(s=>!s.admin_view)),this._prefs,this.hass?.user?.id).find(s=>s.key===this._openGroup&&s.cards.some(i=>i.id===e.id));return!t||t.cards.length<2?[]:t.cards.map((s,i)=>({card:s,label:F(s,i,this.hass?.user?.id)}))}_openGroupObj(){let e=this._open;if(!(!e||!this._openGroup))return y(this._cards.filter(t=>!t.admin_view),this._prefs,this.hass?.user?.id).find(t=>t.key===this._openGroup&&t.cards.some(s=>s.id===e.id))}_renderSelector(e,t){let s=[{m:"auto",label:e("mode_auto_short"),name:e("mode_auto")},{m:"all",label:e("mode_all"),name:e("mode_all")},{m:"favorites",label:"",name:e("mode_favorites"),icon:"mdi:star"},{m:"nearby",label:"",name:e("section_nearby"),icon:"mdi:map-marker-radius"}];return a`<div class="modes" role="radiogroup" aria-label=${e("card_mode_selector")}>
      ${s.map(i=>a`<button role="radio" aria-checked=${i.m===t?"true":"false"}
        aria-label=${i.name} title=${i.name} @click=${()=>this._setMode(i.m)}>
        ${i.icon?a`<ha-icon icon=${i.icon}></ha-icon>`:i.label}</button>`)}
    </div>`}_renderEmpty(e,t){return t==="favorites"?a`<div class="empty">${e("card_empty_favorites")}</div>`:t==="nearby"?a`<div class="empty">${e("card_empty_nearby")}
        ${this._config.show_selector!==!1?a`<button class="link" @click=${()=>this._setMode("auto")}>
          ${e("card_show_auto")}</button>`:u}</div>`:a`<div class="empty">${e("no_cards_card")}</div>`}_openCard(e,t){this._openGroup=e.cards.length>1?e.key:null,this._open=t}_selectTab(e){let t=this._cards.find(s=>s.id===e);!t||t.id===this._open?.id||(this._openGroup&&P(this.hass?.user?.id,this._openGroup,t.id),this._open=t)}async _markUsed(){if(this._open){this._busy=!0;try{this._open=await x(this.hass,this._open.id),this._showToast(f(this.hass)("marked_used"))}catch(e){this._showToast(f(this.hass)("error_generic",{msg:v(e)}),!0)}finally{this._busy=!1}}}_openHub(e,t){e.preventDefault(),this._open=null,R(t?`${C}?card=${encodeURIComponent(t)}`:C)}render(){if(!this.hass)return u;D(this.hass)||j(this.hass).then(o=>{o&&this.requestUpdate()},()=>{});let e=f(this.hass),t=V(this.hass),s=this._visibleGroups(),i=this._openTabs,b=!!this._prefs?.cashier_high_contrast,_=this._mode,m=this._manual,l=this._config.show_selector!==!1,r=this._open,g=this._openGroupObj();return a`
      <ha-card>
        <div class="head">
          <ha-icon icon="mdi:wallet-membership"></ha-icon>
          <span class="title">${e("app_title")}</span>
          ${l?a`<label class="switch">${e("card_manual_order")}
            <input type="checkbox" role="switch" .checked=${m}
              @change=${o=>this._setManual(o.target.checked)} /></label>`:u}
        </div>
        ${l&&m?a`<div class="reorder-row">
            <button class="btn" title=${e("card_reorder_title")} @click=${()=>{this._reorderOpen=!0}}>
              <ha-icon icon="mdi:swap-vertical"></ha-icon>${e("card_reorder")}</button>
          </div>`:l?this._renderSelector(e,_):u}
        ${this._loaded?this._error&&!this._cards.length?a`<div class="empty error-text">${e("error_generic",{msg:this._error})}</div>`:s.length?a`<div class="grid">
              ${s.map(({group:o,first:te})=>a`<lh-card-tile .card=${o.cards[0]} .hass=${this.hass} .t=${e}
                language=${t} layout="grid" .groupCount=${o.cards.length} displayName=${o.name??""}
                @click=${()=>this._openCard(o,te)}></lh-card-tile>`)}
            </div>`:m?a`<div class="empty">${e("no_cards_card")}</div>`:this._renderEmpty(e,_):a`<div class="empty">${e("loading")}</div>`}
        <div class="footer">
          <a href=${C} @click=${o=>this._openHub(o)}>${e("open_hub")}</a>
        </div>
      </ha-card>
      <lh-dialog .open=${!!r} heading=${g?.name||r?.name||""} close-label=${e("close")} @closed=${()=>{this._open=null}}>
        ${r?a`
          ${i.length?a`<div class="tabs" role="tablist" aria-label=${e("tiles_group_tabs")}>
            ${i.map(o=>a`<button role="tab" aria-selected=${o.card.id===r.id?"true":"false"}
              title=${o.card.name} @click=${()=>this._selectTab(o.card.id)}>${o.label}</button>`)}
          </div>`:u}
          <lh-card-tile class="hero" layout="large" .card=${r} .hass=${this.hass} .t=${e} language=${t}></lh-card-tile>
          <button class="barcode-box" aria-label=${e("tiles_cashier_open")} @click=${()=>{this._cashier=!0}}>
            <lh-barcode .code=${r.code} .format=${r.barcode_format}
              error-text=${e("render_error",{format:J[r.barcode_format]??r.barcode_format})}></lh-barcode>
            <div class="code-text">${r.code}</div>
            <span class="tap-hint">${e("tiles_cashier_tap")}</span>
          </button>
          <div class="info muted">
            ${r.kind==="voucher"&&r.balance!==null&&r.balance!==void 0?a`${e("balance")}: <strong>${B(r.balance,r.currency,t)}</strong>`:r.points!==null&&r.points!==void 0?e("points",{count:r.points}):u}
          </div>
          ${this._toast?a`<div class="toast ${this._toastError?"error-text":""}" role="status">${this._toast}</div>`:u}
          <lh-cashier-view .open=${this._cashier} .card=${r} .t=${e} .tabs=${i} ?high-contrast=${b}
            @tab-change=${o=>this._selectTab(o.detail.cardId)}
            @closed=${()=>{this._cashier=!1}}></lh-cashier-view>`:u}
        <button slot="actions" class="btn" @click=${o=>this._openHub(o,r?.id)}>
          <ha-icon icon="mdi:open-in-app"></ha-icon>${e("open_hub")}</button>
        <button slot="actions" class="btn primary" ?disabled=${this._busy} @click=${this._markUsed}>
          <ha-icon icon="mdi:check-circle"></ha-icon>${e("mark_used")}</button>
      </lh-dialog>
      ${l&&m?a`<lh-reorder .open=${this._reorderOpen} .t=${e} .busy=${this._reorderBusy}
        heading=${e("card_reorder_title")} hint=${e("card_reorder_hint")}
        .items=${this._reorderOpen?this._reorderItems():[]}
        @reorder-done=${o=>this._saveOrder(o.detail.keys)}
        @closed=${()=>{this._reorderOpen=!1}}></lh-reorder>`:u}
    `}};n.styles=[K,M`
    ha-card { padding: 12px 16px 8px; }
    .head { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
    .head .title { flex: 1; font-size: 1.2em; font-weight: 500; min-width: 0; }
    .switch {
      display: inline-flex; align-items: center; gap: 8px; cursor: pointer; font-size: 0.85em;
      color: var(--secondary-text-color); min-height: 40px; flex: none;
    }
    .switch input {
      appearance: none; -webkit-appearance: none; width: 36px; height: 20px; border-radius: 10px; margin: 0;
      background: var(--divider-color); position: relative; cursor: pointer; flex: none; transition: background 0.15s;
    }
    .switch input::after {
      content: ""; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%;
      background: #fff; transition: transform 0.15s; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.3);
    }
    .switch input:checked { background: var(--primary-color); }
    .switch input:checked::after { transform: translateX(16px); }
    .switch input:focus-visible { outline: 2px solid var(--primary-color); outline-offset: 2px; }
    .reorder-row { display: flex; margin: 0 0 10px; }
    .reorder-row .btn { min-height: 36px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); gap: 10px; }
    .empty { color: var(--secondary-text-color); padding: 8px 0 12px; }
    .empty .link {
      display: inline; border: none; background: none; padding: 0 0 0 4px; cursor: pointer; font: inherit;
      color: var(--primary-color); font-weight: 500; text-decoration: underline;
    }
    .modes { display: flex; gap: 6px; margin: 0 0 10px; flex-wrap: wrap; }
    .modes button {
      min-height: 36px; min-width: 44px; padding: 0 14px; border-radius: 18px; cursor: pointer; font: inherit;
      display: inline-flex; align-items: center; justify-content: center; --mdc-icon-size: 20px;
      border: 1px solid var(--divider-color); background: transparent; color: var(--primary-text-color);
    }
    .modes button[aria-checked="true"] {
      background: var(--primary-color); color: var(--text-primary-color, #fff); border-color: transparent;
    }
    .modes button:focus-visible { outline: 2px solid var(--primary-color); outline-offset: 2px; }
    .footer { display: flex; justify-content: flex-end; margin-top: 8px; }
    .footer a { color: var(--primary-color); text-decoration: none; font-weight: 500; padding: 8px; }
    .barcode-box { margin-bottom: 12px; }
    .hero { max-width: 240px; margin: 0 auto 12px; }
    lh-barcode { width: 100%; }
    .info { margin-bottom: 8px; }
    button.barcode-box { width: 100%; border: none; cursor: pointer; font: inherit; }
    .tap-hint { color: #555; font-size: 0.8em; }
    .tabs { display: flex; gap: 6px; overflow-x: auto; margin: 0 0 10px; padding: 2px 0 6px; }
    .tabs button {
      flex: none; min-height: 36px; max-width: 50vw; padding: 0 14px; border-radius: 18px; cursor: pointer;
      border: 1px solid var(--divider-color); background: transparent; color: var(--primary-text-color); font: inherit;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .tabs button[aria-selected="true"] { background: var(--primary-color); color: var(--text-primary-color, #fff); border-color: transparent; }
    .toast { font-size: 0.85em; color: var(--success-color, #2e7d32); margin-top: 4px; }
    .toast.error-text { color: var(--error-color, #db4437); }
  `],d([O({attribute:!1})],n.prototype,"hass",2),d([c()],n.prototype,"_config",2),d([c()],n.prototype,"_chosen",2),d([c()],n.prototype,"_manualChosen",2),d([c()],n.prototype,"_reorderOpen",2),d([c()],n.prototype,"_reorderBusy",2),d([c()],n.prototype,"_cards",2),d([c()],n.prototype,"_loaded",2),d([c()],n.prototype,"_error",2),d([c()],n.prototype,"_open",2),d([c()],n.prototype,"_openGroup",2),d([c()],n.prototype,"_prefs",2),d([c()],n.prototype,"_nearIds",2),d([c()],n.prototype,"_busy",2),d([c()],n.prototype,"_cashier",2),d([c()],n.prototype,"_toast",2),d([c()],n.prototype,"_toastError",2);A("loyalty-hub-card-impl",n);export{H as CARD_MODES,se as CONFIG_MODES,n as LoyaltyHubCard,ne as currentUserZones};
