import{J as k,K as $,L as q,M as W,N as X,P as Z,T as J,U as Q,g as y,i as R,j as F,k as w,v as K}from"./chunk-HGIJCH5W.js";import{F as I,Fa as A,G as U,Ha as B,Ma as N,Wa as P,Xa as j,Za as D,_a as f,a as M,ab as V,b as a,e as u,fa as v,g as T,h as O,i as h,k as G,r as x,u as E,v as z,va as S}from"./chunk-WOWQAJDU.js";import{a as l}from"./chunk-LO2NM3CE.js";var Y=["auto","all","favorites","nearby"],te=[...Y,"manual"],H=c=>`loyalty_hub:card_mode:${c??""}:${typeof location<"u"?location.pathname:""}`;function re(c){try{let p=localStorage.getItem(H(c));return Y.includes(p)?p:null}catch{return null}}function se(c,p){try{localStorage.setItem(H(c),p)}catch{}}var L=c=>`loyalty_hub:card_manual:${c??""}:${typeof location<"u"?location.pathname:""}`;function ie(c){try{let p=localStorage.getItem(L(c));return p==="1"?!0:p==="0"?!1:null}catch{return null}}function ae(c,p){try{localStorage.setItem(L(c),p?"1":"0")}catch{}}var C="/loyalty-hub";function oe(c){let p=new Set,e=c.user?.id;if(!e)return p;let t=Object.values(c.states).filter(r=>r.entity_id.startsWith("person.")&&r.attributes?.user_id===e);for(let r of t)for(let i of Object.values(c.states)){if(!i.entity_id.startsWith("zone.")||i.entity_id==="zone.home")continue;let b=i.attributes?.friendly_name===r.state,_=Array.isArray(i.attributes?.persons)&&i.attributes.persons.includes(r.entity_id);(b||_)&&p.add(i.entity_id)}return p}var n=class extends T{constructor(){super(...arguments);this._config={type:"custom:loyalty-hub-card",mode:"auto",max_items:6,show_selector:!0};this._chosen=void 0;this._manualChosen=void 0;this._reorderOpen=!1;this._reorderBusy=!1;this._cards=[];this._loaded=!1;this._error="";this._open=null;this._openGroup=null;this._prefs=null;this._busy=!1;this._cashier=!1;this._toast="";this._toastError=!1;this._auto=new J(()=>this._autoMarkUsed());this._unobserve=null;this._observedFor=null;this._unsub=null;this._subscribing=!1;this._initialized=!1;this._batcher=new z(()=>this.hass,()=>this._cards,e=>this._setCards(e),e=>{this._error=v(e)})}setConfig(e){if(!e)throw new Error("Invalid configuration");let t=e.mode??"auto";if(!te.includes(t))throw new Error(`Invalid mode: ${t}`);let r=Number(e.max_items??6);this._config={...e,mode:t,max_items:Number.isFinite(r)&&r>0?Math.floor(r):6,show_selector:e.show_selector!==!1}}getCardSize(){let e=Math.min(this._visible().length||1,this._config.max_items??6);return 1+Math.ceil(e/2)*2}connectedCallback(){super.connectedCallback(),this._initialized&&(this._batcher.push(null),this._subscribe()),this._auto.attach()}disconnectedCallback(){super.disconnectedCallback();let e=this._unsub;this._unsub=null,e&&Promise.resolve().then(e).catch(()=>{}),this._batcher.cancel(),clearTimeout(this._toastTimer),this._auto.detach(),this._stopObserving()}updated(){this._auto.setDelay(K(this._prefs));let e=this._open?.id??null;if(e!==this._observedFor&&(this._stopObserving(),this._auto.reset(),this._observedFor=e,!e&&this._cashier&&(this._cashier=!1)),e&&!this._unobserve){let t=this.renderRoot.querySelector(".barcode-box");t&&(this._unobserve=Q(t,r=>this._auto.setVisible("dialog",r)))}this._auto.setVisible("cashier",this._cashier)}_stopObserving(){this._unobserve?.(),this._unobserve=null,this._auto.setVisible("dialog",!1)}_showToast(e,t=!1){this._toast=e,this._toastError=t,clearTimeout(this._toastTimer),this._toastTimer=window.setTimeout(()=>{this._toast=""},3e3)}async _autoMarkUsed(){let e=this._open?.id;if(!(!e||this._open?.admin_view))try{let t=this._open?.use_count,r=await x(this.hass,e);this._open?.id===e&&(this._open=r),r.use_count!==t&&this._showToast(f(this.hass)("tiles_auto_used"))}catch{}}willUpdate(e){this._chosen===void 0&&this.hass?.user&&(this._chosen=re(this.hass.user.id)),this._manualChosen===void 0&&this.hass?.user&&(this._manualChosen=ie(this.hass.user.id)),e.has("hass")&&this.hass&&!this._initialized&&(this._initialized=!0,this._load(),this._subscribe())}async _subscribe(){if(!(this._unsub||this._subscribing||!this.hass||!this.isConnected)){this._subscribing=!0;try{let e=await E(this.hass,t=>this._batcher.push(t));this.isConnected?this._unsub=e:await e()}catch{}finally{this._subscribing=!1}}}_setCards(e){this._cards=e,this._error="",this._open&&(this._open=this._cards.find(t=>t.id===this._open?.id)??null)}async _load(){I(this.hass).then(e=>{this._prefs=e},()=>{});try{this._setCards(await G(this.hass)),S(this.hass.user?.id).catch(()=>{})}catch(e){this._error=v(e)}finally{this._loaded=!0}}get _mode(){let e=this._config.mode??"auto",t=e==="manual"?"auto":e;return this._config.show_selector===!1?t:this._chosen??t}get _manual(){let e=this._config.mode==="manual";return this._config.show_selector===!1?e:this._manualChosen??e}_setManual(e){this._manualChosen=e,ae(this.hass?.user?.id,e)}async _saveOrder(e){let t=q(e,$(this._cards,this._prefs,this.hass?.user?.id));this._reorderBusy=!0;try{this._prefs=await U(this.hass,{manual_order:t}),this._reorderOpen=!1}catch(r){this._showToast(f(this.hass)("error_generic",{msg:v(r)}),!0)}finally{this._reorderBusy=!1}}_reorderItems(){return $(this._cards,this._prefs,this.hass?.user?.id).active.map(e=>({key:e.key,label:e.name||e.cards[0].name,color:e.cards[0].color,count:e.cards.length}))}_setMode(e){this._chosen=e,se(this.hass?.user?.id,e)}_isNear(){if(!this.hass)return()=>!1;let e=oe(this.hass);return t=>(t.zones??[]).some(r=>e.has(r))}_matcher(){let e=this._mode;return e==="favorites"?t=>t.favorite:e==="nearby"?this._isNear():()=>!0}_visibleGroups(){if(this._manual){let d=this.hass?.user?.id;return $(this._cards,this._prefs,d).active.map(s=>({group:s,first:w(s,{userId:d,hass:this.hass})})).slice(0,this._config.max_items??6)}let e=this._matcher(),t=this._mode,r=this._cards.filter(d=>!d.admin_view),i=this._prefs?.list_order==="manual",b=t==="auto"?W(r,this._prefs,i):k(r),_=y(b,this._prefs,this.hass?.user?.id);if(t==="auto"){let d=X(_.map(s=>({group:s})),this._isNear());_=[...d.near,...d.favs,...d.rest].map(s=>s.group)}let m=[];for(let d of _){let s=d.cards.filter(e);if(!s.length)continue;let g=t==="all"||t==="auto"||s.length>1?w(d,{userId:this.hass?.user?.id,hass:this.hass}):s[0];m.push({group:d,first:s.includes(g)?g:s[0]})}return m.slice(0,this._config.max_items??6)}_visible(){return this._visibleGroups().map(e=>e.first)}get _openTabs(){let e=this._open;if(!e||!this._openGroup)return[];let t=y(k(this._cards.filter(r=>!r.admin_view)),this._prefs,this.hass?.user?.id).find(r=>r.key===this._openGroup&&r.cards.some(i=>i.id===e.id));return!t||t.cards.length<2?[]:t.cards.map((r,i)=>({card:r,label:R(r,i,this.hass?.user?.id)}))}_openGroupObj(){let e=this._open;if(!(!e||!this._openGroup))return y(this._cards.filter(t=>!t.admin_view),this._prefs,this.hass?.user?.id).find(t=>t.key===this._openGroup&&t.cards.some(r=>r.id===e.id))}_renderSelector(e,t){let r=[{m:"auto",label:e("mode_auto_short"),name:e("mode_auto")},{m:"all",label:e("mode_all"),name:e("mode_all")},{m:"favorites",label:"",name:e("mode_favorites"),icon:"mdi:star"},{m:"nearby",label:"",name:e("section_nearby"),icon:"mdi:map-marker-radius"}];return a`<div class="modes" role="radiogroup" aria-label=${e("card_mode_selector")}>
      ${r.map(i=>a`<button role="radio" aria-checked=${i.m===t?"true":"false"}
        aria-label=${i.name} title=${i.name} @click=${()=>this._setMode(i.m)}>
        ${i.icon?a`<ha-icon icon=${i.icon}></ha-icon>`:i.label}</button>`)}
    </div>`}_renderEmpty(e,t){return t==="favorites"?a`<div class="empty">${e("card_empty_favorites")}</div>`:t==="nearby"?a`<div class="empty">${e("card_empty_nearby")}
        ${this._config.show_selector!==!1?a`<button class="link" @click=${()=>this._setMode("auto")}>
          ${e("card_show_auto")}</button>`:u}</div>`:a`<div class="empty">${e("no_cards_card")}</div>`}_openCard(e,t){this._openGroup=e.cards.length>1?e.key:null,this._open=t}_selectTab(e){let t=this._cards.find(r=>r.id===e);!t||t.id===this._open?.id||(this._openGroup&&F(this.hass?.user?.id,this._openGroup,t.id),this._open=t)}async _markUsed(){if(this._open){this._busy=!0;try{this._open=await x(this.hass,this._open.id),this._showToast(f(this.hass)("marked_used"))}catch(e){this._showToast(f(this.hass)("error_generic",{msg:v(e)}),!0)}finally{this._busy=!1}}}_openHub(e,t){e.preventDefault(),this._open=null,B(t?`${C}?card=${encodeURIComponent(t)}`:C)}render(){if(!this.hass)return u;j(this.hass)||P(this.hass).then(o=>{o&&this.requestUpdate()},()=>{});let e=f(this.hass),t=D(this.hass),r=this._visibleGroups(),i=this._openTabs,b=!!this._prefs?.cashier_high_contrast,_=this._mode,m=this._manual,d=this._config.show_selector!==!1,s=this._open,g=this._openGroupObj();return a`
      <ha-card>
        <div class="head">
          <ha-icon icon="mdi:wallet-membership"></ha-icon>
          <span class="title">${e("app_title")}</span>
          ${d?a`<label class="switch">${e("card_manual_order")}
            <input type="checkbox" role="switch" .checked=${m}
              @change=${o=>this._setManual(o.target.checked)} /></label>`:u}
        </div>
        ${d&&m?a`<div class="reorder-row">
            <button class="btn" title=${e("card_reorder_title")} @click=${()=>{this._reorderOpen=!0}}>
              <ha-icon icon="mdi:swap-vertical"></ha-icon>${e("card_reorder")}</button>
          </div>`:d?this._renderSelector(e,_):u}
        ${this._loaded?this._error&&!this._cards.length?a`<div class="empty error-text">${e("error_generic",{msg:this._error})}</div>`:r.length?a`<div class="grid">
              ${r.map(({group:o,first:ee})=>a`<lh-card-tile .card=${o.cards[0]} .hass=${this.hass} .t=${e}
                language=${t} layout="grid" .groupCount=${o.cards.length} displayName=${o.name??""}
                @click=${()=>this._openCard(o,ee)}></lh-card-tile>`)}
            </div>`:m?a`<div class="empty">${e("no_cards_card")}</div>`:this._renderEmpty(e,_):a`<div class="empty">${e("loading")}</div>`}
        <div class="footer">
          <a href=${C} @click=${o=>this._openHub(o)}>${e("open_hub")}</a>
        </div>
      </ha-card>
      <lh-dialog .open=${!!s} heading=${g?.name||s?.name||""} close-label=${e("close")} @closed=${()=>{this._open=null}}>
        ${s?a`
          ${i.length?a`<div class="tabs" role="tablist" aria-label=${e("tiles_group_tabs")}>
            ${i.map(o=>a`<button role="tab" aria-selected=${o.card.id===s.id?"true":"false"}
              title=${o.card.name} @click=${()=>this._selectTab(o.card.id)}>${o.label}</button>`)}
          </div>`:u}
          <lh-card-tile class="hero" layout="large" .card=${s} .hass=${this.hass} .t=${e} language=${t}></lh-card-tile>
          <button class="barcode-box" aria-label=${e("tiles_cashier_open")} @click=${()=>{this._cashier=!0}}>
            <lh-barcode .code=${s.code} .format=${s.barcode_format}
              error-text=${e("render_error",{format:Z[s.barcode_format]??s.barcode_format})}></lh-barcode>
            <div class="code-text">${s.code}</div>
            <span class="tap-hint">${e("tiles_cashier_tap")}</span>
          </button>
          <div class="info muted">
            ${s.kind==="voucher"&&s.balance!==null&&s.balance!==void 0?a`${e("balance")}: <strong>${N(s.balance,s.currency,t)}</strong>`:s.points!==null&&s.points!==void 0?e("points",{count:s.points}):u}
          </div>
          ${this._toast?a`<div class="toast ${this._toastError?"error-text":""}" role="status">${this._toast}</div>`:u}
          <lh-cashier-view .open=${this._cashier} .card=${s} .t=${e} .tabs=${i} ?high-contrast=${b}
            @tab-change=${o=>this._selectTab(o.detail.cardId)}
            @closed=${()=>{this._cashier=!1}}></lh-cashier-view>`:u}
        <button slot="actions" class="btn" @click=${o=>this._openHub(o,s?.id)}>
          <ha-icon icon="mdi:open-in-app"></ha-icon>${e("open_hub")}</button>
        <button slot="actions" class="btn primary" ?disabled=${this._busy} @click=${this._markUsed}>
          <ha-icon icon="mdi:check-circle"></ha-icon>${e("mark_used")}</button>
      </lh-dialog>
      ${d&&m?a`<lh-reorder .open=${this._reorderOpen} .t=${e} .busy=${this._reorderBusy}
        heading=${e("card_reorder_title")} hint=${e("card_reorder_hint")}
        .items=${this._reorderOpen?this._reorderItems():[]}
        @reorder-done=${o=>this._saveOrder(o.detail.keys)}
        @closed=${()=>{this._reorderOpen=!1}}></lh-reorder>`:u}
    `}};n.styles=[V,M`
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
  `],l([O({attribute:!1})],n.prototype,"hass",2),l([h()],n.prototype,"_config",2),l([h()],n.prototype,"_chosen",2),l([h()],n.prototype,"_manualChosen",2),l([h()],n.prototype,"_reorderOpen",2),l([h()],n.prototype,"_reorderBusy",2),l([h()],n.prototype,"_cards",2),l([h()],n.prototype,"_loaded",2),l([h()],n.prototype,"_error",2),l([h()],n.prototype,"_open",2),l([h()],n.prototype,"_openGroup",2),l([h()],n.prototype,"_prefs",2),l([h()],n.prototype,"_busy",2),l([h()],n.prototype,"_cashier",2),l([h()],n.prototype,"_toast",2),l([h()],n.prototype,"_toastError",2);A("loyalty-hub-card-impl",n);export{Y as CARD_MODES,te as CONFIG_MODES,n as LoyaltyHubCard,oe as currentUserZones};
