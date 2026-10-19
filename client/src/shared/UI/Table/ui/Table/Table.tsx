import {
  type ColumnDef,
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  type InitialTableState,
  type Table,
  useReactTable,
} from '@tanstack/react-table';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { classNames } from '@/shared/utils';

import { calcColumnSizes } from '../../lib/calcColumnSizes';

import classes from './Table.module.scss';

export interface TableProps<T> {
  columnResizeHandler?: (id: string, width: number) => void;
  columns: ColumnDef<T>[];
  constColumns?: (keyof T)[];
  data: T[];
  defaultSorted?: { id: string; desc: boolean };
  getRowClassName?: (row: T) => string;
  getRowId?: (originalRow: T) => string;
  initialState: InitialTableState;
  mobile?: boolean;
  rowClickHandler?: (e: React.MouseEvent, id: string) => void;
  rowContextHandler?: (e: React.MouseEvent, id: string) => void;
  selectedRows?: Record<string, boolean>;
  textAlign?: 'left' | 'right' | 'center';
}

export const TableElement = <T,>(props: TableProps<T>) => {
  const {
    columns,
    data,
    mobile,
    rowContextHandler,
    rowClickHandler,
    constColumns,
    getRowId,
    initialState = {},
    textAlign = 'center',
    selectedRows,
    getRowClassName,
  } = props;

  const columnSizesRef = useRef<Record<string, number>>({});
  const [domNode, setDomNode] = useState<HTMLTableElement>();

  const onRefChange = useCallback((node: HTMLTableElement) => {
    setDomNode(node);
  }, []);

  const table = useReactTable({
    columns,
    data,
    initialState,
    getRowId: getRowId,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    enableColumnResizing: true,
    columnResizeMode: 'onChange',
    state: {
      rowSelection: selectedRows ?? {},
    },
  });
  const { getHeaderGroups, getFlatHeaders } = table;

  // biome-ignore lint/correctness/useExhaustiveDependencies: <explanation>
  useEffect(() => {
    recaclulateColumnSizes();
  }, [domNode]);

  const recaclulateColumnSizes = () => {
    if (!domNode) return;
    const totalWidth = domNode.getBoundingClientRect().width;

    const headers = getFlatHeaders();
    let updateSizes: { [key: string]: number } = {};
    for (let i = 0; i < headers.length; i++) {
      const header = headers[i];
      updateSizes[header.id] = header.getSize();
    }
    updateSizes = calcColumnSizes({
      totalWidth,
      columns: updateSizes,
      constCols: constColumns as string[],
      minColWidth: 30,
    });
    columnSizesRef.current = updateSizes;
  };

  const setColumnsVars = () => {
    const colSizes: { [key: string]: number } = {};

    for (const header in columnSizesRef.current) {
      colSizes[`--header-${header}-size`] = columnSizesRef.current[header];
      colSizes[`--col-${header}-size`] = columnSizesRef.current[header];
    }
    return colSizes;
  };

  //TODO check if no need setColumnsVars
  //biome-ignore lint/correctness/useExhaustiveDependencies: <explanation>
  const columnSizeVars = useMemo(() => {
    recaclulateColumnSizes();
    return setColumnsVars();
  }, [table.getState().columnSizingInfo, table.getState().columnSizing, domNode]);

  return (
    <table
      className={classNames(classes.table, { [classes.mobile]: mobile })}
      data-signature='table-wrapper'
      ref={onRefChange}
      style={{ ...columnSizeVars }}>
      <thead className={classes.tableHeader}>
        {getHeaderGroups().map((headerGroup) => (
          <tr key={headerGroup.id}>
            {headerGroup.headers.map((header) => {
              return (
                <th
                  className={classNames(classes.tableColumn, { [classes.sortable]: header.column.getCanSort() })}
                  key={header.id}
                  onClick={header.column.getToggleSortingHandler()}
                  style={{
                    width: `calc(var(--header-${header?.id}-size) * 1px)`,
                  }}>
                  <div className={classes.headerCellContent}>
                    <span>{flexRender(header.column.columnDef.header, header.getContext())}</span>
                    <span>
                      {{
                        asc: (
                          <svg
                            fill='none'
                            height='16'
                            stroke='currentColor'
                            stroke-linecap='round'
                            stroke-linejoin='round'
                            stroke-width='2'
                            viewBox='0 0 24 24'
                            width='16'
                            xmlns='http://www.w3.org/2000/svg'>
                            <path d='M18 15L12 9L6 15' />
                          </svg>
                        ),
                        desc: (
                          <svg
                            fill='none'
                            height='16'
                            stroke='currentColor'
                            stroke-linecap='round'
                            stroke-linejoin='round'
                            stroke-width='2'
                            viewBox='0 0 24 24'
                            width='16'
                            xmlns='http://www.w3.org/2000/svg'>
                            <path d='M6 9L12 15L18 9' />
                          </svg>
                        ),
                      }[header.column.getIsSorted() as string] ?? null}
                    </span>
                  </div>

                  {header.column.getCanResize() ? (
                    <div
                      className={`${classes.resizer} ${header.column.getIsResizing() ? classes.isResizing : ''}`}
                      onMouseDown={header.getResizeHandler()}
                      onTouchStart={header.getResizeHandler()}
                    />
                  ) : (
                    ''
                  )}
                </th>
              );
            })}
          </tr>
        ))}
      </thead>

      {table.getState().columnSizingInfo.isResizingColumn ? (
        <MemoizedTableBody getRowClassName={getRowClassName} table={table} textAlign={textAlign} />
      ) : (
        <TableBody
          getRowClassName={getRowClassName}
          rowClickHandler={rowClickHandler}
          rowContextHandler={rowContextHandler}
          table={table}
          textAlign={textAlign}
        />
      )}
    </table>
  );
};

interface TableBodyProps<T> {
  getRowClassName?: (row: T) => string;
  rowClickHandler?: (e: React.MouseEvent, id: string) => void;
  rowContextHandler?: (e: React.MouseEvent, id: string) => void;
  table: Table<T>;
  textAlign: 'left' | 'right' | 'center';
}

export const TableBody = <T,>(props: TableBodyProps<T>) => {
  const { table, rowContextHandler, rowClickHandler, textAlign, getRowClassName } = props;

  const contextHandler = (e: React.MouseEvent, id: string) => {
    e.preventDefault();
    if (rowContextHandler) rowContextHandler(e, id);
  };

  const clickHandler = (e: React.MouseEvent, id: string) => {
    if (rowClickHandler) rowClickHandler(e, id);
  };

  return (
    <tbody>
      {table.getRowModel().rows.map((row) => {
        const customClassName = getRowClassName ? getRowClassName(row.original) : '';

        return (
          <tr
            className={classNames(
              classes.table_row,
              {
                [classes.clickable]: !!rowClickHandler,
                [classes.selected]: row.getIsSelected(),
              },
              customClassName ? [customClassName] : undefined,
            )}
            key={row.id}
            onClick={(e) => clickHandler(e, row.id)}
            onContextMenu={(e) => contextHandler(e, row.id)}>
            {row.getVisibleCells().map((cell) => {
              return (
                <td
                  className={classes.table_cell}
                  key={cell.id}
                  style={{
                    width: `calc(var(--col-${cell.column.id}-size) * 1px)`,
                    textAlign: textAlign,
                  }}>
                  <span className={classes.tableCellContent}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</span>
                </td>
              );
            })}
          </tr>
        );
      })}
    </tbody>
  );
};

export const MemoizedTableBody = memo(
  TableBody,
  (prev, next) => prev.table.options.data === next.table.options.data,
) as typeof TableBody;
