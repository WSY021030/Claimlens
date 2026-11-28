
import { useCallback, useEffect, useMemo, useRef } from 'react';
import {
  Background,
  Controls,
  MarkerType,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
} from '@xyflow/react';

import { Maximize2, ZoomIn, ZoomOut } from 'lucide-react';
import GraphNode from './GraphNode.jsx';
import { analysisToGraph } from '../lib/graphAdapter.js';
import { layoutGraph } from '../lib/layout.js';

const nodeTypes = {
  semanticNode: GraphNode,
};

const edgeColors = {
  supports: '#42b77d',
  extends: '#71809a',
  'consistent with': '#71809a',
  contradicts: '#e45d68',
  'mapped evidence': '#94a3b8',
};

// Keep these dimensions consistent with layout.js.
const NODE_SIZES = {
  claim: { width: 190, height: 104 },
  default: { width: 184, height: 122 },
};

function getNodeCenter(node) {
  const size =
    node.data.semanticType === 'claim'
      ? NODE_SIZES.claim
      : NODE_SIZES.default;

  return {
    x: node.position.x + size.width / 2,
    y: node.position.y + size.height / 2,
  };
}

// Choose connection sides based on the final node positions.
function getConnectionHandles(sourceNode, targetNode) {
  const source = getNodeCenter(sourceNode);
  const target = getNodeCenter(targetNode);

  const dx = target.x - source.x;
  const dy = target.y - source.y;

  const horizontalDistance = Math.abs(dx) / 184;
  const verticalDistance = Math.abs(dy) / 122;

  if (horizontalDistance >= verticalDistance) {
    return dx >= 0
      ? {
          sourceHandle: 'right-source',
          targetHandle: 'left-target',
        }
      : {
          sourceHandle: 'left-source',
          targetHandle: 'right-target',
        };
  }

  return dy >= 0
    ? {
        sourceHandle: 'bottom-source',
        targetHandle: 'top-target',
      }
    : {
        sourceHandle: 'top-source',
        targetHandle: 'bottom-target',
      };
}

export default function GraphPane(props) {
  return (
    <ReactFlowProvider>
      <GraphCanvas {...props} />
    </ReactFlowProvider>
  );
}

function GraphCanvas({
  analysis,
  selectedId,
  onSelect,
  categoryFilter = 'all',
  searchQuery = '',
  direction = 'RADIAL',
}) {
  const base = useMemo(
    () => analysisToGraph(analysis),
    [analysis]
  );

  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState([]);

  const { fitView, zoomIn, zoomOut } = useReactFlow();

  // Keep selection separate from layout calculation.
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;

  // 1. Calculate layout, filters, and connection handles.
  useEffect(() => {
    let alive = true;
    let frameId = null;

    // Evidence navigation displays only adopted Evidence, with no Claim nodes
    // or Mapping edges. Filter before layout so no empty Claim slots remain.
    const evidenceOnly = categoryFilter === 'evidence';
    const layoutNodes = evidenceOnly
      ? base.nodes.filter((node) => node.data.semanticType !== 'claim')
      : base.nodes;
    const layoutEdges = evidenceOnly ? [] : base.edges;

    if (layoutNodes.length === 0) {
      setNodes([]);
      setEdges([]);
      return;
    }

    layoutGraph(
      layoutNodes,
      layoutEdges,
      direction
    ).then((laidOut) => {
      if (!alive) return;

      const query = searchQuery.trim().toLowerCase();

      const categoryOk = (node) =>
        categoryFilter === 'all' ||
        (categoryFilter === 'evidence' && node.data.semanticType !== 'claim') ||
        node.data.semanticType === categoryFilter;

      const queryOk = (node) =>
        !query ||
        `${node.data.title} ${node.data.subtitle} ${node.data.meta || ''}`
          .toLowerCase()
          .includes(query);

      const visibleIds = new Set(
        laidOut
          .filter((node) => categoryOk(node) && queryOk(node))
          .map((node) => node.id)
      );

      const nodeById = new Map(
        laidOut.map((node) => [node.id, node])
      );

      const nextNodes = laidOut.map((node) => ({
        ...node,
        hidden: !visibleIds.has(node.id),
        selected: node.id === selectedIdRef.current,
      }));

      const nextEdges = layoutEdges.map((edge) => {
        const sourceNode = nodeById.get(edge.source);
        const targetNode = nodeById.get(edge.target);

        const handles =
          sourceNode && targetNode
            ? getConnectionHandles(sourceNode, targetNode)
            : {};

        const color =
          edgeColors[edge.data?.relation] || '#94a3b8';

        const isSelected =
          edge.source === selectedIdRef.current ||
          edge.target === selectedIdRef.current;

        return {
          ...edge,

          // React Flow default edge is a Bezier curve.
          type: 'default',

          // Dynamically selected connection points.
          ...handles,

          hidden:
            !visibleIds.has(edge.source) ||
            !visibleIds.has(edge.target),

          // Avoid repeating "mapped evidence" on every edge.
          label:
            edge.data?.relation === 'mapped evidence'
              ? undefined
              : edge.data?.relation,

          labelStyle: {
            fill: color,
            fontWeight: 650,
            fontSize: 11,
          },

          labelBgStyle: {
            fill: '#ffffff',
            fillOpacity: 0.92,
          },

          labelBgPadding: [5, 3],
          labelBgBorderRadius: 7,

          style: {
            stroke: color,
            strokeWidth: isSelected ? 2.4 : 1.7,
          },

          markerEnd: {
            type: MarkerType.ArrowClosed,
            color,
          },
        };
      });

      setNodes(nextNodes);
      setEdges(nextEdges);

      frameId = requestAnimationFrame(() => {
        if (alive) {
          fitView({
            padding: 0.16,
            duration: 420,
          });
        }
      });
    }).catch((error) => {
      if (alive) {
        console.error(
          '[ClaimLens] Graph layout failed:',
          error
        );
      }
    });

    return () => {
      alive = false;

      if (frameId !== null) {
        cancelAnimationFrame(frameId);
      }
    };
  }, [
    base,
    categoryFilter,
    direction,
    fitView,
    searchQuery,
    setEdges,
    setNodes,
  ]);

  // 2. Update selection without recalculating layout.
  useEffect(() => {
    setNodes((current) =>
      current.map((node) => ({
        ...node,
        selected: node.id === selectedId,
      }))
    );

    setEdges((current) =>
      current.map((edge) => ({
        ...edge,
        style: {
          ...edge.style,
          strokeWidth:
            edge.source === selectedId ||
            edge.target === selectedId
              ? 2.4
              : 1.7,
        },
      }))
    );
  }, [selectedId, setNodes, setEdges]);

  const handleNodeClick = useCallback(
    (_, node) => {
      onSelect?.(node.id);
    },
    [onSelect]
  );

  return (
    <div className="graph-canvas-wrap">
      {!analysis && (
        <div className="graph-empty-overlay">
          Select text and click Analyze to build
          the evidence graph.
        </div>
      )}

      <div className="graph-floating-controls">
        <button
          onClick={() => zoomIn({ duration: 250 })}
          title="Zoom in"
        >
          <ZoomIn size={15} />
        </button>

        <button
          onClick={() => zoomOut({ duration: 250 })}
          title="Zoom out"
        >
          <ZoomOut size={15} />
        </button>

        <button
          onClick={() =>
            fitView({
              padding: 0.16,
              duration: 300,
            })
          }
          title="Fit view"
        >
          <Maximize2 size={15} />
          Fit view
        </button>
      </div>

      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onNodeClick={handleNodeClick}
        fitView
        nodesDraggable
        nodesConnectable={false}
        elementsSelectable
        minZoom={0.25}
        maxZoom={1.8}
        proOptions={{ hideAttribution: true }}
      >
        <Background
          gap={22}
          size={1}
          color="#eef2f8"
        />

        <Controls
          showInteractive={false}
          className="native-controls"
        />
      </ReactFlow>
    </div>
  );
}
