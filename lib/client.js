// dsh-word-complete — browser half (hand-written bundle)。
// 本阶段：前缀检测纯函数 + 基于官方 [data-input-mirror] 的光标视口测量；
// 补全 UI 与交互在后续提交加入。
window.__ModuleLoader__.load({
	id: "dsh-word-complete",
	factory: (require) => {
		"use strict";
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		var react = require("react");

		/** 是否词字符（与 host 分词规则一致）。 */
		function isWordChar(ch) {
			return /[A-Za-z0-9_$\u3040-\u30ff\uac00-\ud7af\u4e00-\u9fff]/.test(ch);
		}

		/** 取光标前的"正在输入的词"范围；英文前缀不足 2 字符不激活（中文 1 字即激活）。 */
		function prefixAt(draft, caret) {
			if (caret <= 0 || caret > draft.length) return null;
			var start = caret;
			while (start > 0 && isWordChar(draft.charAt(start - 1))) start -= 1;
			var prefix = draft.slice(start, caret);
			if (prefix.length === 0) return null;
			if (/^[A-Za-z0-9_$]+$/.test(prefix) && prefix.length < 2) return null;
			return { start: start, end: caret };
		}

		/** 前缀过滤（词表已按词频降序），最多 8 条。 */
		function matchWords(words, prefix) {
			var out = [];
			for (var i = 0; i < words.length && out.length < 8; i++) {
				if (words[i].w.startsWith(prefix)) out.push(words[i].w);
			}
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

		var inject = ["slots", "sessions"];

		/** 本阶段：测量与纯函数就绪；补全视图与 slot 注册在后续提交加入。 */
		function apply(ctx) {}

		exports.apply = apply;
		exports.inject = inject;
		exports.extractTest = { prefixAt, matchWords };
		return module.exports;
	}
});
