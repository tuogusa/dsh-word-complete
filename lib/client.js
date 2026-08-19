// dsh-word-complete — browser half (hand-written bundle)。
// 注册到官方 slot「conversation.input.overlay」（slash 菜单同款弹层槽位）；
// 输入时检测光标前的词前缀，弹出当前会话出现过的词建议（Notepad++ Word Completion 风格）。
// 窗口经 react-dom Portal 渲染到 document.body（fixed 定位，不受 slot 锚点/transform 祖先影响），
// 位置由光标视口坐标驱动：用 Range 在官方 [data-input-mirror] 镜像文本上测量（与 textarea 排版完全一致）。
// 插入走官方事件 actx.bail("slash/input-insert-text")（带 CAS 与撤销）；光标位置从 textarea DOM 读取。
window.__ModuleLoader__.load({
	id: "dsh-word-complete",
	factory: (require) => {
		"use strict";
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		var react = require("react");
		var reactDom = null;
		try { reactDom = require("react-dom"); } catch (e) { reactDom = null; }
		var createPortal = reactDom !== null && typeof reactDom.createPortal === "function" ? reactDom.createPortal : null;
		if (createPortal === null && typeof console !== "undefined" && typeof console.warn === "function") {
			console.warn("[dsh-word-complete] react-dom 不可用，建议窗口将回退到槽位内渲染（fixed 定位可能受 transform 祖先影响）");
		}
		var h = react.createElement;
		var useState = react.useState;
		var useMemo = react.useMemo;
		var useEffect = react.useEffect;
		var useRef = react.useRef;

		/** 客户端词表缓存：sessionId → { words, lastSeq }（跨会话切换保留，切回秒显）。 */
		var clientWordsCache = new Map();

		/** 词字符分类（与 host 分词规则一致）：latin / kana / hangul / cjk，其它返回 null。 */
		function wordKind(ch) {
			if (/[A-Za-z0-9_$]/.test(ch)) return "latin";
			if (/[\u3040-\u30ff]/.test(ch)) return "kana";
			if (/[\uac00-\ud7af]/.test(ch)) return "hangul";
			if (/[\u4e00-\u9fff]/.test(ch)) return "cjk";
			return null;
		}

		/** 取光标前的"正在输入的词"范围；英文前缀不足 2 字符不激活（中文 1 字即激活）。
		 *  若词前紧邻 "/" 或 "\\"（斜杠命令 / 文件路径 / URL），不激活补全，避免打扰用户输入。 */
		function prefixAt(draft, caret) {
			if (caret <= 0 || caret > draft.length) return null;
			var kind = wordKind(draft.charAt(caret - 1));
			if (kind === null) return null;
			var start = caret;
			while (start > 0 && wordKind(draft.charAt(start - 1)) === kind) start -= 1;
			var prefix = draft.slice(start, caret);
			if (prefix.length === 0) return null;
			if (/^[A-Za-z0-9_$]+$/.test(prefix) && prefix.length < 2) return null;
			// 斜杠/反斜杠后紧跟的词视为命令或路径的一部分，不触发补全
			if (start > 0) {
				var prev = draft.charAt(start - 1);
				if (prev === "/" || prev === "\\") return null;
			}
			return { start: start, end: caret };
		}

		/** 建议生成：只保留**以当前输入内容开头**的词（前缀匹配），
		 *  杜绝 `adds`、`cards`、`words` 这类在输入内容前拼接字母/单词的候选；
		 *  再按接近程度排序：完全匹配最前，其次附加字符更少（更接近），再词频更高，最后词典序。最多 8 条。 */
		function matchWords(words, prefix) {
			var scored = [];
			for (var i = 0; i < words.length; i++) {
				var w = words[i].w;
				if (w.indexOf(prefix) !== 0) continue; // 必须以输入内容开头
				scored.push({
					w: w,
					c: words[i].c || 0,
					exact: w === prefix ? 0 : 1,
					extra: w.length - prefix.length
				});
			}
			scored.sort(function (a, b) {
				if (a.exact !== b.exact) return a.exact - b.exact;
				if (a.extra !== b.extra) return a.extra - b.extra;
				if (b.c !== a.c) return b.c - a.c;
				return a.w < b.w ? -1 : a.w > b.w ? 1 : 0;
			});
			var out = [];
			for (var k = 0; k < scored.length && out.length < 8; k++) out.push(scored[k].w);
			return out;
		}

		/** 找当前会话的输入 textarea。 */
		function composerTextarea() {
			return document.querySelector("[data-composer-card] textarea");
		}

		/** 测量 textarea 光标的视口坐标（返回 { x, top, bottom }，均相对视口）。
		 *  首选：官方自动增高镜像 [data-input-mirror] —— 它与 textarea 共享完全相同的排版规则
		 *  （font-family "DshChipCell"/font-size/line-height/pre-wrap/padding 4px 12px 0 16px），
		 *  且随 [data-input-scroll] 容器一起滚动（textarea 自身 overflow:hidden、永不内滚）。
		 *  用 Range 在镜像文本节点上定位 caret 偏移，rect 即视口坐标——无需复制样式、无需滚动修正。
		 *  失败时退化为自建 mirror（复制 textarea 计算样式 + 滚动容器修正）。 */
		function caretViewportPos(textarea, caret) {
			var card = textarea.closest("[data-composer-card]");
			if (card === null) return null;
			var mirror = card.querySelector("[data-input-mirror]");
			if (mirror !== null && mirror.firstChild !== null && mirror.firstChild.nodeType === 3) {
				var node = mirror.firstChild;
				var off = Math.min(Math.max(0, caret), node.length);
				var range = document.createRange();
				range.setStart(node, off);
				range.collapse(true);
				var rect = range.getBoundingClientRect();
				if (rect !== null && rect.width !== undefined) {
					return { x: rect.left, top: rect.top, bottom: rect.top + rect.height };
				}
			}
			// 退化路径：自建 mirror 复制 textarea 计算样式（与官方共享规则一致），
			// 再加上 textarea 视口偏移与滚动容器修正。
			var cs = window.getComputedStyle(textarea);
			var m2 = document.createElement("div");
			m2.style.cssText = "position:absolute;top:0;left:0;visibility:hidden;pointer-events:none;box-sizing:border-box;white-space:pre-wrap;word-break:break-word;overflow-wrap:anywhere;";
			var copy = ["fontFamily", "fontSize", "lineHeight", "fontWeight", "fontStyle", "letterSpacing", "tabSize", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "borderTopWidth", "borderLeftWidth"];
			for (var i = 0; i < copy.length; i++) {
				try { m2.style[copy[i]] = cs.getPropertyValue(copy[i]); } catch (e2) { /* 忽略不支持的属性 */ }
			}
			m2.style.width = textarea.clientWidth + "px";
			m2.textContent = textarea.value.slice(0, caret);
			var mark = document.createElement("span");
			mark.textContent = "\u200b";
			m2.appendChild(mark);
			document.body.appendChild(m2);
			var mr = mark.getBoundingClientRect();
			m2.parentNode.removeChild(m2);
			var taRect = textarea.getBoundingClientRect();
			var scrollEl = card.querySelector("[data-input-scroll]");
			var st = scrollEl !== null ? scrollEl.scrollTop : 0;
			var sl = scrollEl !== null ? scrollEl.scrollLeft : 0;
			return { x: mr.left + taRect.left - sl, top: mr.top + taRect.top - st, bottom: mr.top + mr.height + taRect.top - st };
		}

		/** 自动完成建议视图（session scope：useInput/inputActions 标准 kit + inject 的 insertWord）。 */
		function WordCompleteView(props) {
			var sessionId = props.sessionId;
			var useInput = props.useInput;
			var insertWord = props.insertWord;
			var draft = useInput(function (s) { return s.draft; });
			var draftRev = useInput(function (s) { return s.draftRev; });

			var wordsPair = useState(null);
			var words = wordsPair[0];
			var setWords = wordsPair[1];

			var caretPair = useState(-1);
			var caret = caretPair[0];
			var setCaret = caretPair[1];

			var composingPair = useState(false);
			var composing = composingPair[0];
			var setComposing = composingPair[1];

			var listRef = useRef(null);

			// 键盘高亮项（0 = 第一项）
			var highlightPair = useState(0);
			var highlight = highlightPair[0];
			var setHighlight = highlightPair[1];

			// 抑制标志：确定（回车/空格/点击）或 ESC 后置 true（窗口关闭），
			// 直到用户输入新的可打印字符才解除（光标移动/导航键不解除）。
			var suppressedRef = useRef(false);
			// 最新激活结果/草稿版本/高亮（keydown 监听器挂载一次，通过 ref 读最新值）
			var liveRef = useRef(null);
			var draftRevRef = useRef(0);
			draftRevRef.current = draftRev;
			var highlightRef = useRef(0);
			highlightRef.current = highlight;

			// 建议窗口的视口坐标（跟随光标；null = 未定位）
			var posPair = useState(null);
			var popupPos = posPair[0];
			var setPopupPos = posPair[1];

			// 词表：挂载预取 + 客户端缓存（挂载即拉，切回会话用缓存秒显）
			useEffect(function () {
				var cancelled = false;
				if (!sessionId) return undefined;
				var cached = clientWordsCache.get(sessionId);
				if (cached !== undefined) setWords(cached.words);
				fetch("/api/word-complete/words?sessionId=" + encodeURIComponent(sessionId))
					.then(function (r) { return r.json(); })
					.then(function (data) {
						if (cancelled || !data || !Array.isArray(data.words)) return;
						clientWordsCache.set(sessionId, { words: data.words, lastSeq: data.lastSeq });
						setWords(data.words);
					})
					.catch(function () { /* 网络失败静默：保持缓存或空表 */ });
				return function () { cancelled = true; };
			}, [sessionId]);

			// 光标与输入法状态：DOM 事件同步 textarea 的 selectionStart
			useEffect(function () {
				function syncCaret() {
					var ta = composerTextarea();
					if (ta !== null) setCaret(ta.selectionStart ?? -1);
				}
				function onBlur(ev) {
					var ta = composerTextarea();
					if (ta !== null && ev.target === ta) setCaret(-1);
				}
				function onCompStart() {
					setComposing(true);
					setCaret(-1);
				}
				function onCompEnd() {
					setComposing(false);
					syncCaret();
				}
				document.addEventListener("selectionchange", syncCaret);
				document.addEventListener("keyup", syncCaret);
				document.addEventListener("click", syncCaret);
				document.addEventListener("blur", onBlur, true);
				document.addEventListener("compositionstart", onCompStart, true);
				document.addEventListener("compositionend", onCompEnd, true);
				return function () {
					document.removeEventListener("selectionchange", syncCaret);
					document.removeEventListener("keyup", syncCaret);
					document.removeEventListener("click", syncCaret);
					document.removeEventListener("blur", onBlur, true);
					document.removeEventListener("compositionstart", onCompStart, true);
					document.removeEventListener("compositionend", onCompEnd, true);
				};
			}, []);

			// 激活计算：当前前缀 + 匹配建议（确定/ESC 后抑制，直到输入新字符）
			var result = useMemo(function () {
				if (composing || caret < 0 || words === null) return null;
				if (suppressedRef.current) return null;
				var span = prefixAt(draft, caret);
				if (span === null) return null;
				var prefix = draft.slice(span.start, span.end);
				var matches = matchWords(words, prefix);
				if (matches.length === 0) return null;
				return { span: span, prefix: prefix, matches: matches };
			}, [composing, caret, draft, words]);
			liveRef.current = result;

			// 激活结果变化时重置高亮到第一项
			useEffect(function () {
				setHighlight(0);
			}, [result]);

			// 测量并定位窗口：fixed 视口坐标，窗口底边在光标行顶上方 8px（上方空间不足则顶边在行底下方 8px），
			// 水平对齐光标 x 并 clamp 进视口。窗口渲染在 document.body（Portal），不受任何 transform/定位祖先影响。
			function measurePopup() {
				var state = liveRef.current;
				if (state === null) {
					setPopupPos(null);
					return;
				}
				var ta = composerTextarea();
				if (ta === null) return;
				var caretPos = caretViewportPos(ta, ta.selectionStart ?? 0);
				if (caretPos === null) return;
				var vw = window.innerWidth;
				var vh = window.innerHeight;
				var estHeight = 39 + 32 * state.matches.length + 8; // 容器 39 + 每项 32 + 间隙 8
				var above = caretPos.top - estHeight - 8 > 8;
				var next = {
					x: Math.max(8, Math.min(caretPos.x, vw - 228)),
					above: above,
					top: above ? null : caretPos.bottom + 8,
					bottom: above ? vh - caretPos.top + 8 : null,
					maxWidth: Math.max(220, vw - 16)
				};
				setPopupPos(function (prev) {
					if (prev !== null && prev.x === next.x && prev.above === next.above && prev.top === next.top && prev.bottom === next.bottom && prev.maxWidth === next.maxWidth) return prev;
					return next;
				});
			}
			// 激活结果 / 光标 / 草稿变化时重测（打字时逐字跟随光标）
			useEffect(function () {
				measurePopup();
			}, [result, caret, draft]);
			// 滚动（滚动容器）与窗口尺寸变化时重测，保持跟随
			useEffect(function () {
				window.addEventListener("resize", measurePopup);
				document.addEventListener("scroll", measurePopup, true);
				return function () {
					window.removeEventListener("resize", measurePopup);
					document.removeEventListener("scroll", measurePopup, true);
				};
			}, []);

			// 选中建议：官方 insert-text 事件（CAS + 撤销），成功后关闭窗口（抑制）并把光标移到插入词后
			function pick(word) {
				var state = liveRef.current;
				if (state === null) return;
				// 所选词与当前前缀完全相同（用户已把整个词输入完整）：官方 insertText 是恒等替换，
				// 不产生任何草稿变化，界面会毫无反应。此时视为“确认当前词”：直接关闭窗口
				// （同 ESC 路径），光标本就在该词末尾，继续输入下一个字即可重新激活。
				if (word === state.prefix) {
					suppressedRef.current = true;
					setCaret(-1);
					return;
				}
				var applied = false;
				if (typeof insertWord === "function") {
					try {
						applied = insertWord(word, { start: state.span.start, end: state.span.end, draftRev: draftRevRef.current }) === true;
					} catch (e) {
						applied = false;
					}
				}
				if (applied) {
					suppressedRef.current = true;
					var pos = state.span.start + word.length;
					window.setTimeout(function () {
						requestAnimationFrame(function () {
							var ta = composerTextarea();
							if (ta !== null) {
								try { ta.setSelectionRange(pos, pos); } catch (e) { /* 忽略 */ }
							}
						});
					}, 0);
				}
			}

			// 键盘交互：↑↓ 选择、回车确定、ESC 关闭（document 捕获阶段拦截，阻止 DSH 处理）
			useEffect(function () {
				function onKeyDown(ev) {
					if (ev.isComposing) return;
					var key = ev.key;
					// 输入新的可打印字符、或删除键（编辑刚插入的词）时解除抑制，允许重新激活
					if ((key.length === 1 && !ev.ctrlKey && !ev.metaKey && !ev.altKey) || key === "Backspace" || key === "Delete") {
						suppressedRef.current = false;
					}
					var state = liveRef.current;
					if (state === null) return;
					if (key === "ArrowDown") {
						ev.preventDefault();
						ev.stopPropagation();
						setHighlight(function (prev) { return (prev + 1) % state.matches.length; });
					} else if (key === "ArrowUp") {
						ev.preventDefault();
						ev.stopPropagation();
						setHighlight(function (prev) { return (prev - 1 + state.matches.length) % state.matches.length; });
					} else if (key === "Enter") {
						ev.preventDefault();
						ev.stopPropagation();
						var w = state.matches[highlightRef.current];
						if (w !== undefined) pick(w);
					} else if (key === "Escape") {
						ev.preventDefault();
						ev.stopPropagation();
						suppressedRef.current = true;
						setCaret(-1);
					}
				}
				document.addEventListener("keydown", onKeyDown, true);
				return function () {
					document.removeEventListener("keydown", onKeyDown, true);
				};
			}, []);

			// 高亮项变化时滚动到可见
			useEffect(function () {
				if (result === null || listRef.current === null) return;
				var el = listRef.current.querySelector('[data-wc-index="' + highlight + '"]');
				if (el !== null && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "nearest" });
			}, [highlight, result]);

			if (result === null) return null;
			// 定位尚未测出时先不渲染，避免窗口在错误位置闪现
			if (popupPos === null) return null;

			// 窗口定位：Portal 到 document.body + fixed，跟随光标视口坐标（上方优先，放不下翻转到下方）
			var popup = h("div", {
				ref: listRef,
				role: "listbox",
				"aria-label": "单词建议",
				style: {
					position: "fixed",
					left: popupPos.x + "px",
					top: popupPos.top !== null ? popupPos.top + "px" : "auto",
					bottom: popupPos.bottom !== null ? popupPos.bottom + "px" : "auto",
					zIndex: 10000,
					boxSizing: "border-box",
					border: "1px solid var(--dsw-alias-border-inverted, #333)",
					background: "var(--dsw-specific-menu, #ffffff)",
					minWidth: "220px",
					maxWidth: popupPos.maxWidth + "px",
					maxHeight: "280px",
					overflowY: "auto",
					overflowX: "hidden",
					boxShadow: "var(--dsw-shadow-lv3, 0 8px 24px rgba(0,0,0,0.18))",
					borderRadius: "12px",
					padding: "4px",
					display: "flex",
					flexDirection: "column"
				}
			},
				h("div", {
					style: {
						padding: "4px 8px",
						fontSize: "12px",
						color: "var(--dsw-alias-label-tertiary, #94a3b8)",
						borderBottom: "1px solid var(--dsw-alias-border-l1, #e2e8f0)",
						marginBottom: "2px"
					}
				}, "单词建议"),
				result.matches.map(function (word, idx) {
					var active = idx === highlight;
					return h("button", {
						key: word,
						type: "button",
						role: "option",
						"aria-selected": active,
						"data-wc-index": idx,
						onMouseDown: function (ev) {
							ev.preventDefault();
							pick(word);
						},
						onMouseEnter: function () { setHighlight(idx); },
						style: {
							display: "block",
							width: "100%",
							textAlign: "left",
							border: "none",
							background: active ? "var(--dsw-alias-interactive-bg-hover, #f1f5f9)" : "transparent",
							borderRadius: "8px",
							padding: "6px 8px",
							fontSize: "13px",
							lineHeight: "20px",
							fontFamily: "inherit",
							color: "var(--dsw-alias-label-primary, #0f172a)",
							cursor: "pointer",
							overflow: "hidden",
							textOverflow: "ellipsis",
							whiteSpace: "nowrap"
						}
					}, word);
				})
			);
			return createPortal !== null ? createPortal(popup, document.body) : popup;
		}

		var inject = ["slots", "sessions"];

		function apply(ctx) {
			ctx.effect(function () {
				return ctx.slots.register({
					name: "conversation.input.overlay",
					id: "word-complete",
					registrant: "dsh-word-complete",
					inject: function (sessionId) {
						var actx = ctx.sessions.scope(sessionId);
						return {
							/** 通过官方输入事件插入文本（span CAS）；返回是否真正应用。 */
							insertWord: function (text, span) {
								if (actx === undefined || typeof actx.bail !== "function") return false;
								try {
									return actx.bail(actx, "slash/input-insert-text", { text: text, span: span }) === true;
								} catch (e) {
									return false;
								}
							}
						};
					}
				}, WordCompleteView);
			}, "dsh-word-complete: slot registration");
		}

		exports.apply = apply;
		exports.inject = inject;
		exports.extractTest = { prefixAt, matchWords };
		return module.exports;
	}
});
