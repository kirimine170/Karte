import { timerFlush, type ForceCenter, type ForceLink, type Simulation } from 'd3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import GraphModule from '../graph-d3';

type GraphNode = { id: string; x?: number; y?: number };
type GraphLink = { source: GraphNode; target: GraphNode };
type TestGraph = GraphModule & {
    simulation: Simulation<GraphNode, GraphLink> | null;
    handleResize: EventListener;
    handleVisibility: EventListener;
};

describe('graph simulation', () => {
    let graph: TestGraph;
    let tab: HTMLElement;
    let hidden: boolean;
    let width: number;
    let observe: ReturnType<typeof vi.fn>;
    let disconnect: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        vi.useFakeTimers();
        hidden = false;
        width = 600;
        vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
        observe = vi.fn();
        disconnect = vi.fn();
        vi.stubGlobal('ResizeObserver', class {
            observe = observe;
            disconnect = disconnect;
        });
        document.body.innerHTML = '<div id="graph-tab"><div id="graph-container"></div></div>';
        tab = document.getElementById('graph-tab')!;
        vi.spyOn(document.getElementById('graph-container')!, 'getBoundingClientRect')
            .mockImplementation(() => new DOMRect(0, 0, width, 400));
        graph = new GraphModule('graph-container') as TestGraph;
    });

    afterEach(() => {
        graph.destroy();
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    function loadGraph() {
        graph.setData({
            Nodes: [{ ID: 'a' }, { ID: 'b' }, { ID: 'tag', Kind: 'tag' }],
            Edges: [
                { Source: 'a', Target: 'b' },
                { Source: 'b', Target: 'tag', Kind: 'tag' },
                { Source: 'tag', Target: 'a' },
            ],
        });
    }

    function setHidden(value: boolean) {
        hidden = value;
        document.dispatchEvent(new Event('visibilitychange'));
    }

    it('stops the previous layout and only simulates visible nodes and links', () => {
        loadGraph();
        const first = graph.simulation!;
        const stopFirst = vi.spyOn(first, 'stop');

        graph.toggleTagNodes();
        expect(stopFirst).toHaveBeenCalledOnce();
        expect(graph.simulation!.nodes().map(node => node.id)).toEqual(['a', 'b']);
        expect((graph.simulation!.force('link') as ForceLink<GraphNode, GraphLink>).links()).toHaveLength(1);
        expect(tab.querySelectorAll('circle')).toHaveLength(2);
        expect(tab.querySelectorAll('line')).toHaveLength(1);

        graph.toggleTagNodes();
        expect(graph.simulation!.nodes()).toHaveLength(3);
        expect((graph.simulation!.force('link') as ForceLink<GraphNode, GraphLink>).links()).toHaveLength(3);

        const stopLast = vi.spyOn(graph.simulation!, 'stop');
        graph.setData({ nodes: [], edges: [] });
        expect(stopLast).toHaveBeenCalledOnce();
        expect(graph.simulation).toBeNull();
        expect(tab.querySelectorAll('circle')).toHaveLength(0);
    });

    it('pauses when either the tab or the document is hidden', async () => {
        loadGraph();
        const simulation = graph.simulation!;
        const restart = vi.spyOn(simulation, 'restart');
        const stop = vi.spyOn(simulation, 'stop');

        tab.classList.add('active');
        await Promise.resolve();
        expect(restart).toHaveBeenCalledOnce();

        setHidden(true);
        expect(stop).toHaveBeenCalledOnce();
        tab.classList.remove('active');
        await Promise.resolve();
        setHidden(false);
        expect(restart).toHaveBeenCalledOnce();

        tab.classList.add('active');
        await Promise.resolve();
        expect(restart).toHaveBeenCalledTimes(2);
        stop.mockClear();
        tab.classList.remove('active');
        await Promise.resolve();
        expect(stop).toHaveBeenCalledOnce();
    });

    it('lets D3 cool down and only reheats a settled layout when the size changes', () => {
        tab.classList.add('active');
        loadGraph();
        const simulation = graph.simulation!;
        const stop = vi.spyOn(simulation, 'stop');
        const restart = vi.spyOn(simulation, 'restart');

        // Flush real D3 timer callbacks with alpha near the end of cooling.
        simulation.alpha(simulation.alphaMin()).alphaDecay(0.5);
        const ended = vi.fn();
        simulation.on('end', ended);
        timerFlush();
        expect(ended).toHaveBeenCalledOnce();
        const alpha = simulation.alpha();
        expect(alpha).toBeLessThan(simulation.alphaMin());
        timerFlush();
        expect(simulation.alpha()).toBe(alpha);

        setHidden(true);
        setHidden(false);
        window.dispatchEvent(new Event('resize'));
        vi.advanceTimersByTime(50);
        expect(restart).not.toHaveBeenCalled();
        expect(stop).toHaveBeenCalled();

        width = 800;
        window.dispatchEvent(new Event('resize'));
        vi.advanceTimersByTime(50);
        expect(restart).toHaveBeenCalledOnce();
        expect((simulation.force('center') as ForceCenter<GraphNode>).x()).toBe(400);
    });

    it('clears pending work and removes listeners on destroy', async () => {
        tab.classList.add('active');
        loadGraph();
        await Promise.resolve();
        const stop = vi.spyOn(graph.simulation!, 'stop');
        const sync = vi.spyOn(graph, 'syncSimulation');
        const center = vi.spyOn(graph, 'centerView');
        const removeWindow = vi.spyOn(window, 'removeEventListener');
        const removeDocument = vi.spyOn(document, 'removeEventListener');

        graph.setFocus({ roots: ['a'], depth: 3 });
        window.dispatchEvent(new Event('resize'));
        expect(observe).toHaveBeenCalledWith(document.getElementById('graph-container'));
        graph.destroy();
        expect(stop).toHaveBeenCalledOnce();
        expect(disconnect).toHaveBeenCalledOnce();
        expect(removeWindow).toHaveBeenCalledWith('resize', graph.handleResize);
        expect(removeDocument).toHaveBeenCalledWith('visibilitychange', graph.handleVisibility);

        tab.classList.remove('active');
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event('resize'));
        await Promise.resolve();
        vi.advanceTimersByTime(600);
        expect(sync).not.toHaveBeenCalled();
        expect(center).not.toHaveBeenCalled();
        expect(document.querySelector('#graph-tooltip, #graph-container svg')).toBeNull();
    });
});
