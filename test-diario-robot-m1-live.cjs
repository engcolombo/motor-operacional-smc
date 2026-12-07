const fs = require("node:fs");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const html = fs.readFileSync(__dirname + "/diario-pro-plus.html", "utf8");
const sql = fs.readFileSync(__dirname + "/supabase-robot-live-v8-m1.sql", "utf8");
const source = fs.readFileSync(__dirname + "/diario-robot-m1-live.js", "utf8");
const coreSource = fs.readFileSync(__dirname + "/diario-core.js", "utf8");

function boot(options = {}) {
    const nodes = new Map();
    const updates = [];
    const upserts = [];
    const syncedCalls = [];
    let currentRow = options.initialRow ?? null;
    let queryError = options.queryError ?? null;
    let confirmResult = options.confirmResult ?? true;

    const node = (id) => {
        if (!nodes.has(id)) {
            nodes.set(id, {
                id,
                value: "",
                innerHTML: "",
                textContent: "",
                className: "",
                hidden: false,
                disabled: false,
                classList: {
                    _set: new Set(),
                    toggle(cls, force) {
                        if (force) this._set.add(cls);
                        else this._set.delete(cls);
                    },
                    contains(cls) {
                        return this._set.has(cls);
                    }
                },
                addEventListener(type, fn) {
                    this["on" + type] = fn;
                }
            });
        }
        return nodes.get(id);
    };

    const ctx = {
        console,
        Date,
        Math,
        Number,
        String,
        Boolean,
        Object,
        Array,
        JSON,
        document: {
            hidden: false,
            getElementById: node,
            addEventListener() {}
        },
        window: {
            confirm: () => confirmResult,
            addEventListener() {},
            syncRobotTradesFromLive: (recent, accCount, expectedMagic) => {
                syncedCalls.push({ recent, accCount, expectedMagic });
            }
        },
        alert: (m) => ctx.alerts.push(m),
        toast: (m) => ctx.toasts.push(m),
        escapeHtml: (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
        fmtCurrency: (v) => `${v < 0 ? "-" : ""}R$ ${Math.abs(v).toFixed(2).replace(".", ",")}`,
        setTimeout: () => 1,
        clearTimeout() {},
        alerts: [],
        toasts: [],
        state: { view: options.view || "robot-m1" },
        currentUser: options.loggedIn === false ? null : { id: "user-123" },
        canUseCloud: () => Boolean(ctx.currentUser),
        supabaseClient: {
            from(table) {
                assert.equal(table, "robot_live_status_v8_m1");
                return {
                    select() {
                        return {
                            eq() {
                                return {
                                    async maybeSingle() {
                                        if (queryError) return { data: null, error: queryError };
                                        return { data: currentRow, error: null };
                                    }
                                };
                            }
                        };
                    },
                    update(payload) {
                        updates.push(payload);
                        return {
                            eq() {
                                return {
                                    select() {
                                        return {
                                            async single() {
                                                currentRow = {
                                                    ...(currentRow || {}),
                                                    ...payload
                                                };
                                                return { data: currentRow, error: null };
                                            }
                                        };
                                    }
                                };
                            }
                        };
                    },
                    upsert(payload) {
                        upserts.push(payload);
                        return {
                            select() {
                                return {
                                    async single() {
                                        currentRow = payload;
                                        return { data: currentRow, error: null };
                                    }
                                };
                            }
                        };
                    }
                };
            }
        }
    };
    ctx.window.document = ctx.document;
    vm.createContext(ctx);
    vm.runInContext(source, ctx);
    ctx.window.RobotM1LiveMonitor.init();
    return {
        ctx,
        monitor: ctx.window.RobotM1LiveMonitor,
        node,
        updates,
        upserts,
        syncedCalls,
        setRow(r) { currentRow = r; }
    };
}

function bootCoreM1(trades, magicOverride = 26002803) {
    const start = coreSource.indexOf("function parseRobotCsv(");
    const end = coreSource.indexOf("function drawCapitalCurve(");
    assert(start >= 0 && end > start, "Trecho de renderRobotM1 não encontrado em diario-core.js");
    const domNodes = {
        fRobotM1Magic: { value: "" },
        fRobotM1Symbol: { value: "" },
        robotM1Summary: { textContent: "" },
        robotM1Kpis: { innerHTML: "" },
        robotM1TradesBox: { innerHTML: "" },
        robotM1EquityCanvas: { getContext: () => ({ clearRect() {} }) }
    };
    const coreCtx = {
        console,
        Date,
        Math,
        Number,
        String,
        Boolean,
        Object,
        Array,
        Set,
        Map,
        RegExp,
        JSON,
        state: {
            trades,
            robot: { magic: 26002801, symbol: "" },
            robotM1: { magic: magicOverride, symbol: "" },
            view: "robot-m1"
        },
        ROBOT_M1_DEFAULTS: { magic: 26002803, symbol: "" },
        ROBOT_SOURCE: "robo_smc",
        isRobotTrade: (t) => t?.source === "robo_smc",
        robotTrades: () => coreCtx.state.trades.filter((t) => t?.source === "robo_smc"),
        manualTrades: () => coreCtx.state.trades.filter((t) => t?.source !== "robo_smc"),
        $: (id) => domNodes[id] || null,
        tradeNetPnl: (t) => Number(t.pnl || 0),
        fmtCurrency: (v) => `${v < 0 ? "-" : ""}R$ ${Math.abs(v).toFixed(2).replace(".", ",")}`,
        fmtPct: (v) => `${Number(v || 0).toFixed(1)}%`,
        fmtDateShort: (d) => String(d || "").slice(0, 10),
        escapeHtml: (s) => String(s),
        drawCapitalCurve: () => {},
        requestAnimationFrame: (fn) => fn(),
        window: {}
    };
    vm.createContext(coreCtx);
    vm.runInContext(coreSource.slice(start, end), coreCtx);
    coreCtx.renderRobotM1();
    return {
        html: domNodes.robotM1Kpis.innerHTML,
        summary: domNodes.robotM1Summary.textContent,
        tradesHtml: domNodes.robotM1TradesBox.innerHTML
    };
}

(async () => {
    // 1. HTML structure: duplicated tab + preserved original tab
    assert.match(html, /data-view="robot"/);
    assert.match(html, /data-view="robot-m1"/);
    const robotSectionIdx = html.indexOf('<section class="view" id="view-robot">');
    const robotM1SectionIdx = html.indexOf('<section class="view" id="view-robot-m1">');
    assert(robotSectionIdx > 0, "Aba original #view-robot deve permanecer intacta");
    assert(robotM1SectionIdx > robotSectionIdx, "Nova aba #view-robot-m1 deve existir logo após #view-robot");
    assert.match(html, /<script src="diario-robot-live\.js\?v=/);
    assert.match(html, /<script src="diario-robot-m1-live\.js\?v=20261207-poi-v8-m1"><\/script>/);

    // 2. SQL security / RLS
    assert.match(sql, /create table if not exists public\.robot_live_status_v8_m1/i);
    assert.match(sql, /enable row level security/i);
    assert.match(sql, /force row level security/i);
    assert.match(sql, /revoke all on public\.robot_live_status_v8_m1 from anon/i);
    assert.match(sql, /\(select auth\.uid\(\)\) = user_id/i);

    // 3. Guest mode
    const guest = boot({ loggedIn: false });
    assert.equal(guest.node("robotM1LiveBadge").textContent, "Sem login");
    assert.equal(guest.node("btnRobotM1LivePause").disabled, true);
    assert.equal(guest.node("btnRobotM1LiveFlatten").disabled, true);

    // 4. Missing table 42P01
    const missing = boot({ queryError: { code: "42P01", message: 'relation "robot_live_status_v8_m1" does not exist' } });
    await missing.monitor.refresh();
    assert.equal(missing.node("robotM1LiveBadge").textContent, "Erro de leitura");
    assert.match(missing.node("robotM1LiveAlert").textContent, /supabase-robot-live-v8-m1\.sql/);

    // 5. Reject telemetry from wrong engine or wrong magic (26002801)
    const freshIso = new Date().toISOString();
    const wrongEngine = boot({
        initialRow: {
            telemetry_updated_at: freshIso,
            telemetry: {
                engine: "poi_deterministico_v8",
                magic: 26002801,
                v8: { setup_name: "V8_BC75_AV2" }
            }
        }
    });
    await wrongEngine.monitor.refresh();
    assert.equal(wrongEngine.node("robotM1LiveBadge").textContent, "Aguardando MT5");
    assert.equal(wrongEngine.syncedCalls.length, 0);

    // 6. Stale telemetry (> 50s)
    const staleIso = new Date(Date.now() - 120 * 1000).toISOString();
    const stale = boot({
        initialRow: {
            telemetry_updated_at: staleIso,
            telemetry: {
                engine: "poi_v8_plus_modelo1",
                magic: 26002803,
                session_date: "2026-12-07",
                symbol: "WINZ26",
                v8: { setup_name: "V8_BC75_NL_AV2", warmup_ready: true },
                mt5: { connected: true, mode: "DEMO", magic: 26002803 },
                daily_stats: { rejections: {}, recent_events: [] }
            }
        }
    });
    await stale.monitor.refresh();
    assert.equal(stale.node("robotM1LiveBadge").textContent, "Desatualizado / Offline");

    // 7. Live V8 + Modelo #1 telemetry, XSS escape, Modelo #1 row & syncRobotTradesFromLive magic=26002803
    const live = boot({
        initialRow: {
            telemetry_updated_at: freshIso,
            telemetry: {
                engine: "poi_v8_plus_modelo1",
                robot_name: "SMC POI V8 NL + Modelo #1",
                generated_at_utc: freshIso,
                session_date: "2026-12-07",
                symbol: "WINZ26",
                magic: 26002803,
                v8: {
                    setup_name: "V8_BC75_NL_AV2",
                    lunch_blocked: true,
                    lunch_window: "12:00-15:00",
                    target_rr: 4.0,
                    base_target_rr: 4.0,
                    avg_daily_range_pts: 2800,
                    vol_mod_enabled: true,
                    vol_mod_days: 20,
                    barrier_opp: true,
                    barrier_opp_r: 2.0,
                    avwap_tf: "M5",
                    avwap_days: 5,
                    order_mode: "Limite 1:1",
                    risk_per_trade_brl: 150,
                    max_contracts: 5,
                    warmup_ready: true,
                    emergency_paused: false,
                    operating_state: "OPERACIONAL · MONITORANDO",
                    ctx_buy: { a: true, a_min: 12, b: false, c: false, d: false },
                    ctx_sell: { a: false, b: false, c: false, d: true, d_min: 5 },
                    avwap: { tf: "M5", buy_count: 2, nearest_buy: 171100, sell_count: 1, nearest_sell: 171500, rule_dir: "NENHUMA", atr42: 195 },
                    engine_counts: { blocks: 12, levels: 9, captures: 4, pois_today: 2 },
                    armed_zones_count: 1,
                    armed_detail: "COMPRA 171200 <script>alert(1)</script>",
                    last_gate_log: "V8 OK <img src=x onerror=alert(2)>",
                    last_signal_info: "M1_POI COMPRA 171200 SL:171050 TP:171800 5c",
                    modelo1: {
                        enabled: true,
                        warmup_ready: true,
                        ttl_min: 60,
                        score_min: 6.0,
                        lunch_blocked: false,
                        macro_trend: 1,
                        daily_bias: 2,
                        active_bias: 1,
                        buy_score: 7.5,
                        sell_score: 2.0,
                        approved: 2,
                        dispatched: 2,
                        cancels_2r: 1,
                        expired: 0,
                        armed: "M1_POI BUY 171200 SL:171050 TP:171800 (5c)<svg onload=alert(3)>",
                        last_decision: "ARMADO M1_POI <script>bad()</script>"
                    }
                },
                mt5: {
                    connected: true,
                    mode: "DEMO",
                    magic: 26002803,
                    has_position: false,
                    has_pending: false,
                    daily_closed_pl: 300,
                    floating_pl: 0,
                    daily_total_pl: 300,
                    daily_trades_count: 2,
                    daily_consec_losses: 0,
                    balance: 10300,
                    equity: 10300,
                    accumulated: {
                        magic: 26002803,
                        trades: 2,
                        wins: 1,
                        losses: 1,
                        bes: 0,
                        net_pl: 300,
                        fees: 0,
                        winrate: 50,
                        profit_factor: 3.0,
                        profit_factor_infinite: false,
                        expectancy_brl: 150,
                        max_dd_brl: 150,
                        r_trades: 2,
                        total_r: 2.0,
                        expectancy_r: 1.0,
                        max_dd_r: 1.0,
                        first_close_ts: 1796644800,
                        last_close_ts: 1796652000
                    }
                },
                daily_stats: {
                    pois_formed_today: 2,
                    signals_executed: 2,
                    rejections: {
                        gate_v8: { total: 1, reasons: { v8_avwap_barrier: 1 } },
                        risco: { total: 1, reasons: { m1_precross_abort: 1 } }
                    },
                    recent_events: [
                        { time_brt: "10:15:00", kind: "signal_dispatched", category: "modelo1", reason: "m1_ok", detail: "M1_POI OK" }
                    ]
                },
                recent_closed_trades: [
                    { id: "robo-26002803-101", magic: 26002803, symbol: "WINZ26", setupName: "M1_POI_DF_4R", pnl: 450 }
                ]
            },
            control: { paused: false, flatten_seq: 0 },
            control_ack: { paused: false, last_flatten_seq: 0 }
        }
    });
    await live.monitor.refresh();
    assert.equal(live.node("robotM1LiveBadge").textContent, "Ao vivo · MT5");
    const stateHtml = live.node("robotM1LiveStateRows").innerHTML;
    assert.match(stateHtml, /Modelo #1 \(M1\)/);
    assert.match(stateHtml, /Macro:1 · BIAS:2\/1 · Sc B:7\.5 S:2\.0 \(≥6\.0\) · TTL 60m · Almoço M1:LIVRE · Ok:2 C2R:1 Exp:0/);
    assert.doesNotMatch(stateHtml, /<script>/);
    assert.doesNotMatch(stateHtml, /<img /);
    assert.doesNotMatch(stateHtml, /<svg /);
    assert.match(stateHtml, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.match(live.node("robotM1LiveAccMeta").textContent, /Magic 26002803/);
    assert.equal(live.syncedCalls.length, 1);
    assert.equal(live.syncedCalls[0].expectedMagic, 26002803);

    // 8. Pause & FLATTEN commands isolated to robot_live_status_v8_m1
    await live.monitor.togglePause();
    assert.equal(live.updates.length, 1);
    assert.equal(live.updates[0].control.paused, true);
    await live.monitor.triggerFlatten();
    assert.equal(live.updates.length, 2);
    assert.equal(live.updates[1].control.flatten_seq, 1);
    assert.equal(live.updates[1].control.reason, "web_emergency_flatten");

    // 9. Strict Magic separation in diario-core.js renderRobotM1 (ignores 26002801, breaks down V8 + M1 branches)
    const coreM1 = bootCoreM1([
        {
            id: "robo-26002801-1",
            date: "2026-12-07T09:30:00-03:00",
            closeDate: "2026-12-07T09:40:00-03:00",
            symbol: "WINZ26",
            side: "long",
            setupName: "V8_BC75_AV2",
            context: "A:10m B:0 C:0 D:0",
            source: "robo_smc",
            magic: 26002801,
            pnl: 999
        },
        {
            id: "robo-26002803-10",
            date: "2026-12-07T10:00:00-03:00",
            closeDate: "2026-12-07T10:20:00-03:00",
            symbol: "WINZ26",
            side: "long",
            setupName: "V8_BC75_NL_AV2",
            context: "A:15m B:0 C:0 D:0",
            source: "robo_smc",
            magic: 26002803,
            pnl: 400
        },
        {
            id: "robo-26002803-11",
            date: "2026-12-07T11:00:00-03:00",
            closeDate: "2026-12-07T11:10:00-03:00",
            symbol: "WINZ26",
            side: "short",
            setupName: "M1_OB50_2R",
            context: "Sc7.5 CAP_EXP",
            source: "robo_smc",
            magic: 26002803,
            pnl: 250
        },
        {
            id: "robo-26002803-12",
            date: "2026-12-07T13:00:00-03:00",
            closeDate: "2026-12-07T13:15:00-03:00",
            symbol: "WINZ26",
            side: "long",
            setupName: "M1_RET50_2R",
            context: "Sc6.2 CAP_SUT",
            source: "robo_smc",
            magic: 26002803,
            pnl: -150
        },
        {
            id: "robo-26002803-13",
            date: "2026-12-07T15:00:00-03:00",
            closeDate: "2026-12-07T15:25:00-03:00",
            symbol: "WINZ26",
            side: "short",
            setupName: "M1_POI_DF_4R",
            context: "Sc8.1 POI",
            source: "robo_smc",
            magic: 26002803,
            pnl: 500
        }
    ]);
    assert.match(coreM1.summary, /4 trades/);
    assert.match(coreM1.summary, /magic 26002803/);
    assert.doesNotMatch(coreM1.tradesHtml, /robo-26002801-1/);
    assert.match(coreM1.html, /P&L total liq\.<\/div>\s*<div class="value">R\$\s1000,00<\/div>/);
    assert.match(coreM1.html, /Contexto A \(Liq\)<\/div>\s*<div class="value">R\$\s400,00<\/div>/);
    assert.match(coreM1.html, /M1 OB 50% \(2R\)<\/div>\s*<div class="value">R\$\s250,00<\/div>/);
    assert.match(coreM1.html, /M1 RET 50% \(2R\)<\/div>\s*<div class="value">-R\$\s150,00<\/div>/);
    assert.match(coreM1.html, /M1 POI \[D\.\.F\] \(4R\)<\/div>\s*<div class="value">R\$\s500,00<\/div>/);

    console.log("PASS: POI V8 NL + Modelo #1 (Magic 26002803) HTML tab, SQL RLS, offline/wrong-engine isolation, live M1 telemetry, XSS escape, pause/flatten, and strict Magic 26002803 KPI breakdown.");
})().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});
