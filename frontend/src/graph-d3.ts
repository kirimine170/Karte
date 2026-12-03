import { icon } from './components/icons';
// @ts-nocheck
// D3.jsベースのグラフ描画モジュール

import * as d3 from 'd3';

class GraphD3Module {
    constructor(containerId) {
        // d3 is imported via ES module bundler (Vite)

        this.container = document.getElementById(containerId);
        this.data = { nodes: [], edges: [] };
        this.style = {
            nodeSize: { min: 16, max: 48 },
            edgeWidth: { min: 1, max: 6 },
            palette: {
                note: '#3498db',
                board: '#b7791f',
                'asset:image': '#e74c3c',
                missing: '#95a5a6',
                wikilink: '#2c3e50',
                markdown_link: '#34495e',
                quote: '#f39c12',
                img: '#9b59b6',
                tag: '#10b981' // Green color for tag nodes
            }
        };
        this.showTagNodes = true; // Default: show tag nodes
        this.focus = { roots: [], depth: 3 };
        this.eventHandlers = {};

        this.svg = null;
        this.scene = null;
        this.simulation = null;
        this.nodeElements = null;
        this.edgeElements = null;
        this.labelElements = null;
        this.zoomBehavior = null;
        this.zoomTransform = d3.zoomIdentity;

        this.tooltip = null;
        this.resizeObserver = null;
        this.tabObserver = null;
        this.resizeTimeout = null;
        this.centerTimeout = null;
        this.focusTimeout = null;
        this.needsCenter = false;
        this.visible = false;
        this.size = null;

        this.init();
    }

    init() {
        if (!this.container) {
            throw new Error(`Container with id '${this.containerId}' not found`);
        }

        console.log('Initializing SVG for container:', this.container);
        console.log('Container dimensions:', {
            width: this.container.clientWidth,
            height: this.container.clientHeight,
            offsetWidth: this.container.offsetWidth,
            offsetHeight: this.container.offsetHeight
        });

        // SVG要素を作成（viewBoxなし、CSSのみでサイズ追従）
        // エディタ側（textarea/iframe）と同じアプローチ：CSSのみで親要素に追従
        this.svg = d3.select(this.container)
            .append('svg')
            .attr('width', '100%')
            .attr('height', '100%')
            .style('display', 'block');

        this.scene = this.svg.append('g').attr('class', 'graph-scene');

        console.log('SVG created successfully:', !!this.svg);

        // ツールチップ用のdivを作成
        this.tooltip = d3.select('body')
            .append('div')
            .attr('id', 'graph-tooltip')
            .style('opacity', 0)
            .style('position', 'absolute')
            .style('background', 'rgba(0, 0, 0, 0.9)')
            .style('color', 'white')
            .style('padding', '8px 12px')
            .style('border-radius', '4px')
            .style('font-size', '12px')
            .style('pointer-events', 'none')
            .style('z-index', '1000');

        // イベントリスナーを設定
        this.setupEventListeners();
    }

    isVisible() {
        return !document.hidden
            && (!this.tab || this.tab.classList.contains('active'));
    }

    syncSimulation() {
        if (!this.simulation) return;

        const visible = this.isVisible();
        const wasVisible = this.visible;
        this.visible = visible;
        if (!visible) {
            this.simulation.stop();
            clearTimeout(this.centerTimeout);
            this.centerTimeout = null;
            if (this.focusTimeout !== null) {
                clearTimeout(this.focusTimeout);
                this.focusTimeout = null;
                this.needsCenter = true;
            }
            return;
        }

        const { width, height } = this.container.getBoundingClientRect();
        const sizeChanged = width > 0 && height > 0
            && (width !== this.size?.width || height !== this.size?.height);
        if (sizeChanged) {
            this.size = { width, height };
            this.simulation.force('center').x(width / 2).y(height / 2);
            this.simulation.alpha(Math.max(0.3, this.simulation.alpha()));
        }

        if ((sizeChanged || !wasVisible) && this.simulation.alpha() >= this.simulation.alphaMin()) {
            this.simulation.restart();
        }

        if (this.needsCenter && this.centerTimeout === null) {
            this.centerTimeout = setTimeout(() => {
                this.centerTimeout = null;
                if (!this.isVisible()) return;
                this.needsCenter = false;
                this.centerView();
            }, 500);
        }
    }

    setupEventListeners() {
        this.handleResize = () => {
            clearTimeout(this.resizeTimeout);
            this.resizeTimeout = setTimeout(() => this.syncSimulation(), 50);
        };
        this.handleVisibility = () => this.syncSimulation();

        window.addEventListener('resize', this.handleResize);
        document.addEventListener('visibilitychange', this.handleVisibility);

        this.tab = this.container.closest('#graph-tab');
        if (this.tab) {
            this.tabObserver = new MutationObserver(this.handleVisibility);
            this.tabObserver.observe(this.tab, { attributes: true, attributeFilter: ['class'] });
        }

        if (typeof ResizeObserver !== 'undefined') {
            this.resizeObserver = new ResizeObserver(this.handleResize);
            this.resizeObserver.observe(this.container);
        }
    }

    // API メソッド

    setData(graph) {
        console.log('GraphD3Module.setData called with:', graph);
        if (!graph || (!graph.nodes && !graph.Nodes)) {
            console.warn('setData called with invalid graph data');
            return;
        }
        // Normalize data structure (support both lowercase and uppercase field names)
        this.data = {
            nodes: graph.nodes || graph.Nodes || [],
            edges: graph.edges || graph.Edges || []
        };
        // Normalize node IDs (convert ID to id for consistency)
        this.data.nodes = this.data.nodes.map(node => {
            if (node.ID && !node.id) {
                node.id = node.ID;
            }
            if (node.Kind && !node.kind) {
                node.kind = node.Kind;
            }
            if (node.Label && !node.label) {
                node.label = node.Label;
            }
            if (node.Tags && !node.tags) {
                node.tags = node.Tags;
            }
            // Debug: log tag nodes
            if (node.kind === 'tag' || node.Kind === 'tag') {
                console.log('Found tag node:', node.id || node.ID, node.label || node.Label);
            }
            return node;
        });

        // Count tag nodes
        const tagNodeCount = this.data.nodes.filter(n => (n.kind || n.Kind) === 'tag').length;
        const tagEdgeCount = this.data.edges.filter(e => (e.kind || e.Kind) === 'tag').length;
        console.log(`Graph data: ${this.data.nodes.length} nodes (${tagNodeCount} tag nodes), ${this.data.edges.length} edges (${tagEdgeCount} tag edges)`);
        // Normalize edge IDs and references
        this.data.edges = this.data.edges.map(edge => {
            if (edge.ID && !edge.id) {
                edge.id = edge.ID;
            }
            if (edge.Kind && !edge.kind) {
                edge.kind = edge.Kind;
            }
            if (edge.Source && !edge.source) {
                edge.source = edge.Source;
            }
            if (edge.Target && !edge.target) {
                edge.target = edge.Target;
            }
            return edge;
        });
        console.log('Normalized data:', this.data);
        this.render();
    }

    // Toggle tag nodes visibility
    toggleTagNodes() {
        this.showTagNodes = !this.showTagNodes;
        this.render();
    }

    mergeData(patch) {
        // 差分更新（簡易実装）
        if (patch.nodes) {
            patch.nodes.forEach(node => {
                const index = this.data.nodes.findIndex(n => n.id === node.id);
                if (index >= 0) {
                    this.data.nodes[index] = node;
                } else {
                    this.data.nodes.push(node);
                }
            });
        }
        if (patch.edges) {
            patch.edges.forEach(edge => {
                const index = this.data.edges.findIndex(e => e.id === edge.id);
                if (index >= 0) {
                    this.data.edges[index] = edge;
                } else {
                    this.data.edges.push(edge);
                }
            });
        }
        this.render();
    }

    setFocus({ roots, depth }) {
        this.focus = { roots, depth };
        this.applyFocus();
    }

    setStyle(style) {
        this.style = { ...this.style, ...style };
        this.render();
    }

    setLayout({ name, options = {} }) {
        console.log(`Setting layout to: ${name}`);
        this.render();
    }

    on(event, handler) {
        if (!this.eventHandlers[event]) {
            this.eventHandlers[event] = [];
        }
        this.eventHandlers[event].push(handler);
    }

    emit(event, data) {
        if (this.eventHandlers[event]) {
            this.eventHandlers[event].forEach(handler => handler(data));
        }
    }

    // 内部メソッド

    render() {
        console.log('render() called');
        console.log('SVG exists:', !!this.svg);
        console.log('Data nodes:', this.data.nodes?.length || 0);
        console.log('Data edges:', this.data.edges?.length || 0);

        if (!this.svg) {
            console.error('SVG is not initialized');
            return;
        }

        this.stopSimulation();

        // 既存の要素を削除
        this.svg.selectAll('*').remove();
        this.scene = this.svg.append('g').attr('class', 'graph-scene');

        const visibleNodes = this.data.nodes.filter(node =>
            this.showTagNodes || (node.kind || node.Kind) !== 'tag'
        );
        if (visibleNodes.length === 0) return;

        const nodesById = new Map(visibleNodes.map(node => [node.id || node.ID, node]));
        const visibleEdges = [];
        for (const edge of this.data.edges) {
            if (!this.showTagNodes && (edge.kind || edge.Kind) === 'tag') continue;
            const source = nodesById.get(edge.source || edge.Source);
            const target = nodesById.get(edge.target || edge.Target);
            if (source && target) {
                visibleEdges.push({ ...edge, source, target });
            }
        }

        const { width, height } = this.container.getBoundingClientRect();
        this.size = width > 0 && height > 0 ? { width, height } : null;

        // カスタムforce: 枠への斥力
        const self = this;
        function forceBoundary(alpha) {
            const margin = 50; // マージン距離
            const strength = 0.3; // 斥力の強度

            if (!self.size) return;
            const { width: currentWidth, height: currentHeight } = self.size;

            for (const node of visibleNodes) {
                if (node.x == null || node.y == null) continue;

                // ノードの半径を取得
                const nodeRadius = self.getNodeSize(node);

                // 左端への斥力
                if (node.x < margin + nodeRadius) {
                    const distance = margin + nodeRadius - node.x;
                    node.vx = (node.vx || 0) + (distance * strength * alpha);
                }
                // 右端への斥力
                if (node.x > currentWidth - margin - nodeRadius) {
                    const distance = node.x - (currentWidth - margin - nodeRadius);
                    node.vx = (node.vx || 0) - (distance * strength * alpha);
                }
                // 上端への斥力
                if (node.y < margin + nodeRadius) {
                    const distance = margin + nodeRadius - node.y;
                    node.vy = (node.vy || 0) + (distance * strength * alpha);
                }
                // 下端への斥力
                if (node.y > currentHeight - margin - nodeRadius) {
                    const distance = node.y - (currentHeight - margin - nodeRadius);
                    node.vy = (node.vy || 0) - (distance * strength * alpha);
                }
            }
        }

        this.simulation = d3.forceSimulation(visibleNodes)
            .stop()
            .force('link', d3.forceLink(visibleEdges)
                .id(d => d.id || d.ID)
                .distance(100)
            )
            .force('charge', d3.forceManyBody().strength(-500))
            .force('center', d3.forceCenter((this.size?.width || 800) / 2, (this.size?.height || 600) / 2).strength(0.1))
            .force('collision', d3.forceCollide().radius(30))
            .force('boundary', forceBoundary);

        this.edgeElements = this.scene.append('g')
            .selectAll('line')
            .data(visibleEdges)
            .enter()
            .append('line')
            .attr('stroke', d => this.getEdgeColor(d))
            .attr('stroke-width', d => this.getEdgeWidth(d.weight))
            .attr('stroke-dasharray', d => this.getEdgeDash(d.kind))
            .attr('marker-end', 'url(#arrowhead)')
            .attr('class', d => d.targetUpdated ? 'edge-updated' : 'edge-normal')
            .attr('cursor', 'pointer')
            .on('mouseover', (event, d) => {
                this.showTooltip(event, d);
            })
            .on('mouseout', () => {
                this.hideTooltip();
            });

        this.nodeElements = this.scene.append('g')
            .selectAll('circle')
            .data(visibleNodes)
            .enter()
            .append('circle')
            .attr('r', d => this.getNodeSize(d))
            .attr('fill', d => this.getNodeColor(d))
            .attr('stroke', '#fff')
            .attr('stroke-width', 2)
            .call(this.drag());

        // ラベルを描画
        this.labelElements = this.scene.append('g')
            .selectAll('text')
            .data(visibleNodes)
            .enter()
            .append('text')
            .text(d => d.label)
            .attr('dx', 0)
            .attr('dy', 5)
            .attr('text-anchor', 'middle')
            .attr('fill', '#fff')
            .attr('font-size', '12px')
            .attr('pointer-events', 'none');

        // 矢印マーカーを定義
        const defs = this.svg.append('defs');
        const marker = defs.append('marker')
            .attr('id', 'arrowhead')
            .attr('viewBox', '0 -5 10 10')
            .attr('refX', 25)
            .attr('refY', 0)
            .attr('markerWidth', 6)
            .attr('markerHeight', 6)
            .attr('orient', 'auto');

        marker.append('path')
            .attr('d', 'M0,-5L10,0L0,5')
            .attr('fill', '#999');

        this.setupZoomBehavior();

        // イベントリスナー
        this.nodeElements
            .on('click', (event, d) => {
                this.emit('node:click', d);
            })
            .on('mouseover', (event, d) => {
                this.showTooltip(event, d);
            })
            .on('mouseout', () => {
                this.hideTooltip();
            });

        // シミュレーションを開始
        this.simulation.on('tick', () => {
            this.edgeElements
                .attr('x1', d => d.source.x)
                .attr('y1', d => d.source.y)
                .attr('x2', d => d.target.x)
                .attr('y2', d => d.target.y);

            this.nodeElements
                .attr('cx', d => d.x)
                .attr('cy', d => d.y);

            this.labelElements
                .attr('x', d => d.x)
                .attr('y', d => d.y);
        });

        this.needsCenter = true;
        this.syncSimulation();
    }

    drag() {
        const simulation = this.simulation;
        return d3.drag()
            .on('start', (event, d) => {
                if (simulation !== this.simulation || !this.isVisible()) return;
                if (!event.active) simulation.alphaTarget(0.3).restart();
                d.fx = d.x;
                d.fy = d.y;
            })
            .on('drag', (event, d) => {
                if (simulation !== this.simulation || !this.isVisible()) return;
                d.fx = event.x;
                d.fy = event.y;
                this.applyRealTimeRepulsion(d);
            })
            .on('end', (event, d) => {
                if (!event.active) simulation.alphaTarget(0);
                d.fx = null;
                d.fy = null;
            });
    }

    applyRealTimeRepulsion(draggedNode) {
        const repulsionStrength = 1000;
        const repulsionRadius = 150;

        this.simulation.nodes().forEach(node => {
            if (node.id === draggedNode.id) return;

            const dx = draggedNode.x - node.x;
            const dy = draggedNode.y - node.y;
            const distance = Math.sqrt(dx * dx + dy * dy);

            if (distance < repulsionRadius && distance > 0) {
                const force = repulsionStrength / (distance * distance);
                const normalizedX = dx / distance;
                const normalizedY = dy / distance;

                node.x -= normalizedX * force * 0.01;
                node.y -= normalizedY * force * 0.01;
            }
        });
    }

    centerView() {
        const nodes = this.simulation?.nodes();
        if (!nodes?.length) return;

        const centerX = d3.mean(nodes, node => node.x);
        const centerY = d3.mean(nodes, node => node.y);

        console.log(`Centering view on centroid: (${centerX.toFixed(2)}, ${centerY.toFixed(2)})`);

        // ビューを調整（ズーム/パンの実装は省略）
        const width = this.container.clientWidth;
        const height = this.container.clientHeight;

        const scale = this.zoomTransform?.k || 1;
        this.zoomTransform = d3.zoomIdentity.translate(width / 2 - centerX * scale, height / 2 - centerY * scale).scale(scale);
        this.applyZoomTransform();
    }

    applyFocus() {
        // フォーカス機能の実装（簡易版）
        if (!this.nodeElements || !this.focus.roots?.length) {
            return;
        }

        // フォーカスされたノードを強調
        this.nodeElements
            .attr('opacity', d => this.focus.roots.includes(d.id) ? 1 : 0.3)
            .attr('stroke-width', d => this.focus.roots.includes(d.id) ? 3 : 2);

        clearTimeout(this.focusTimeout);
        if (this.isVisible()) {
            this.focusTimeout = setTimeout(() => {
                this.focusTimeout = null;
                if (this.isVisible()) this.centerView();
            }, 100);
        } else {
            this.needsCenter = true;
        }
    }

    showTooltip(event, data) {
        let content = '';

        const kind = data.kind || data.Kind;
        const label = data.label || data.Label;
        const id = data.id || data.ID;

        // ノードの場合
        if (kind && (kind === 'note' || kind === 'board' || kind === 'asset:image' || kind === 'tag')) {
            const tags = data.tags || data.Tags || [];
            content = `
                <div style="font-weight: bold; margin-bottom: 4px;">${label || 'Unknown'}</div>
                <div><strong>ID:</strong> ${id || 'N/A'}</div>
                <div><strong>Type:</strong> ${kind || 'N/A'}</div>
                ${kind !== 'tag' ? `<div><strong>Exists:</strong> ${(data.exists !== undefined ? data.exists : data.Exists) ? 'Yes' : 'No'}</div>` : ''}
                <div><strong>Incoming:</strong> ${data.degIn || data.DegIn || 0}</div>
                <div><strong>Outgoing:</strong> ${data.degOut || data.DegOut || 0}</div>
                ${tags.length > 0 ? `<div><strong>Tags:</strong> ${tags.join(', ')}</div>` : ''}
                ${data.hash || data.Hash ? `<div><strong>Hash:</strong> ${(data.hash || data.Hash).substring(0, 8)}...</div>` : ''}
            `;
        } else {
            // エッジの場合
            const source = data.source?.id || data.source?.ID || data.source || data.Source || '';
            const target = data.target?.id || data.target?.ID || data.target || data.Target || '';
            content = `
                <div style="font-weight: bold; margin-bottom: 4px;" class="graph-icon-row">Link: ${source.split('/').pop() || 'Unknown'} ${icon('arrow-right', 16)} ${target.split('/').pop() || 'Unknown'}</div>
                <div><strong>Type:</strong> ${kind || 'N/A'}</div>
                <div><strong>Weight:</strong> ${data.weight || data.Weight || 1}</div>
                ${(data.targetUpdated || data.TargetUpdated) ? `<div class="graph-icon-row">${icon('triangle-alert', 16)}<strong>Target Updated</strong></div>` : ''}
                ${data.sourceHash || data.SourceHash ? `<div><strong>Source Hash:</strong> ${(data.sourceHash || data.SourceHash).substring(0, 8)}...</div>` : ''}
                ${data.targetHash || data.TargetHash ? `<div><strong>Target Hash:</strong> ${(data.targetHash || data.TargetHash).substring(0, 8)}...</div>` : ''}
            `;
        }

        this.tooltip
            .style('left', (event.pageX + 10) + 'px')
            .style('top', (event.pageY - 10) + 'px')
            .html(content)
            .style('opacity', 1);
    }

    hideTooltip() {
        this.tooltip.style('opacity', 0);
    }

    // ヘルパーメソッド

    getNodeSize(node) {
        const deg = (node.degIn || 0) + (node.degOut || 0);
        return Math.max(
            this.style.nodeSize.min,
            Math.min(this.style.nodeSize.max, 16 + 4 * Math.sqrt(deg))
        );
    }

    getNodeColor(node) {
        const kind = node.kind || node.Kind;
        const exists = node.exists !== undefined ? node.exists : node.Exists;
        if (!exists) return this.style.palette.missing;
        return this.style.palette[kind] || this.style.palette.note;
    }

    getEdgeColor(edge) {
        const kind = edge.kind || edge.Kind;

        // ターゲットが更新された場合は警告色（オレンジ/黄色）
        if (edge.targetUpdated || edge.TargetUpdated) {
            return '#f39c12'; // オレンジ色
        }

        // タグエッジには特別な色
        if (kind === 'tag') {
            return '#10b981'; // タグノードと同じ緑色
        }

        return this.style.palette[kind] || this.style.palette.wikilink;
    }

    getEdgeWidth(weight) {
        return Math.max(
            this.style.edgeWidth.min,
            Math.min(this.style.edgeWidth.max, 1 + (weight || 1))
        );
    }

    getEdgeDash(kind) {
        switch (kind) {
            case 'quote': return '5,5';
            case 'img': return '3,3';
            default: return 'none';
        }
    }

    // ユーティリティメソッド

    fit() {
        // 実装省略
        console.log('fit() called');
    }

    center() {
        // 実装省略
        console.log('center() called');
    }

    stopSimulation() {
        this.simulation?.on('tick', null).stop();
        this.simulation = null;
        this.nodeElements = null;
        this.visible = false;
        clearTimeout(this.centerTimeout);
        this.centerTimeout = null;
        clearTimeout(this.focusTimeout);
        this.focusTimeout = null;
    }

    destroy() {
        this.nodeElements?.on('.drag', null);
        this.stopSimulation();
        clearTimeout(this.resizeTimeout);
        window.removeEventListener('resize', this.handleResize);
        document.removeEventListener('visibilitychange', this.handleVisibility);
        this.resizeObserver?.disconnect();
        this.tabObserver?.disconnect();
        this.zoomBehavior?.on('zoom', null);
        this.svg?.on('.zoom', null).remove();
        this.svg = null;
        this.tooltip?.remove();
        this.eventHandlers = {};
    }

    setupZoomBehavior() {
        if (!this.svg || !this.scene) {
            return;
        }

        this.zoomBehavior = d3.zoom()
            .scaleExtent([0.25, 4])
            .filter((event) => {
                const target = event.target;
                if (event.type === 'dblclick') {
                    return false;
                }
                if (target && target.closest && target.closest('circle')) {
                    return false;
                }
                return true;
            })
            .on('zoom', (event) => {
                this.zoomTransform = event.transform;
                this.applyZoomTransform();
            });

        this.svg.call(this.zoomBehavior);
        this.svg.on('wheel.zoom', null);
        this.svg.call(this.zoomBehavior).on('wheel.zoom', (event) => {
            event.preventDefault();
            this.zoomBehavior.wheelDelta(() => -event.deltaY * (event.ctrlKey ? 0.004 : 0.0025));
            this.zoomBehavior.scaleBy(this.svg, Math.pow(2, -event.deltaY * (event.ctrlKey ? 0.004 : 0.0025)), d3.pointer(event));
        });
        this.applyZoomTransform();
    }

    applyZoomTransform() {
        if (!this.scene) {
            return;
        }
        this.scene.attr('transform', this.zoomTransform.toString());
    }
}

export default GraphD3Module;
