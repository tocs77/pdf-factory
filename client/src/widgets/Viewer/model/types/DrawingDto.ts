export interface BoundingBox {
  bottom: number;
  left: number;
  right: number;
  top: number;
}

export interface DrawingDto {
  boundingBox: BoundingBox;
  data: string;
  fileId: string;
  id: string;
  image: string;
  pageNumber: number;
  type: string;
}
