
import { memo } from 'react';
import { Handle, Position } from '@xyflow/react';
import {
  BarChart3,
  BookOpenText,
  FileText,
  Quote,
  Table2
} from 'lucide-react';

const typeIcon = {
  claim: Quote,
  text: FileText,
  figure: BarChart3,
  table: Table2,
  reference: BookOpenText,
};

// Four connection directions.
const handlePositions = [
  { side: 'top', position: Position.Top },
  { side: 'right', position: Position.Right },
  { side: 'bottom', position: Position.Bottom },
  { side: 'left', position: Position.Left },
];

function GraphNode({ data, selected }) {
  const Icon = typeIcon[data.semanticType] || FileText;
  const isClaim = data.semanticType === 'claim';

  return (
    <div
      className={`graph-node graph-node-${data.semanticType} ${
        selected ? 'selected' : ''
      }`}
    >
      {/* Four-direction connection handles */}
      {handlePositions.map(({ side, position }) => (
        <Handle
          key={`${side}-target`}
          id={`${side}-target`}
          type="target"
          position={position}
          className="node-handle"
          style={{
            opacity: 0,
            pointerEvents: 'none',
          }}
        />
      ))}

      {handlePositions.map(({ side, position }) => (
        <Handle
          key={`${side}-source`}
          id={`${side}-source`}
          type="source"
          position={position}
          className="node-handle"
          style={{
            opacity: 0,
            pointerEvents: 'none',
          }}
        />
      ))}

      <div className="node-title-row">
        <span className="node-icon">
          <Icon size={15} />
        </span>

        <strong>{data.title}</strong>

        {data.meta && (
          <small>{data.meta}</small>
        )}
      </div>

      <div
        className="node-subtitle"
        title={data.subtitle}
      >
        {data.subtitle?.length > 120
          ? `${data.subtitle.slice(0, 120)}…`
          : data.subtitle}
      </div>

      {data.semanticType === 'figure' && <MiniChart />}
      {data.semanticType === 'table' && <MiniTable />}
      {data.semanticType === 'text' && <MiniText />}

      {isClaim && data.claimType && (
        <div className="claim-chip">
          {data.claimType}
        </div>
      )}
    </div>
  );
}

function MiniChart() {
  return (
    <div className="mini-node-chart">
      <span style={{ height: '36%' }} />
      <span style={{ height: '72%' }} />
    </div>
  );
}

function MiniTable() {
  return (
    <div className="mini-node-table">
      {Array.from({ length: 9 }).map((_, i) => (
        <i key={i} />
      ))}
    </div>
  );
}

function MiniText() {
  return (
    <div className="mini-node-text">
      <i />
      <i />
      <i />
      <i />
    </div>
  );
}

export default memo(GraphNode);
