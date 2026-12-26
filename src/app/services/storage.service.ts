import { inject, Injectable, NgZone } from '@angular/core';
import {
  Firestore,
  collection,
  doc,
  setDoc,
  deleteDoc,
  onSnapshot,
  query,
  orderBy,
  limit,
} from '@angular/fire/firestore';
import { Observable } from 'rxjs';
import {
  TrailerPreset,
  CargoPreset,
  LayoutPalletInfo,
  LayoutSnapshot,
} from '../models/cargo.models';

export type { TrailerPreset, CargoPreset, LayoutPalletInfo, LayoutSnapshot };

@Injectable({ providedIn: 'root' })
export class StorageService {
  private readonly firestore = inject(Firestore);
  private readonly ngZone = inject(NgZone);

  /** Unique ID for the current browser session */
  private readonly currentSessionId = Date.now().toString();

  /** Get all trailers for user (real-time stream) */
  getTrailers(uid: string): Observable<TrailerPreset[]> {
    return new Observable<TrailerPreset[]>((subscriber) => {
      const colRef = collection(this.firestore, `users/${uid}/trailers`);
      const unsubscribe = onSnapshot(
        colRef,
        (snapshot) => {
          const trailers: TrailerPreset[] = [];
          snapshot.forEach((docSnap) => {
            trailers.push({ id: docSnap.id, ...docSnap.data() } as TrailerPreset);
          });
          this.ngZone.run(() => subscriber.next(trailers));
        },
        (error) => {
          console.error('[Firestore] Trailers snapshot error:', error);
          this.ngZone.run(() => subscriber.error(error));
        }
      );
      return unsubscribe;
    });
  }

  /** Add or update trailer */
  async saveTrailer(uid: string, trailer: TrailerPreset): Promise<void> {
    const docRef = doc(this.firestore, `users/${uid}/trailers/${trailer.id}`);
    await setDoc(docRef, trailer);
  }

  /** Delete trailer */
  async deleteTrailer(uid: string, id: string): Promise<void> {
    const docRef = doc(this.firestore, `users/${uid}/trailers/${id}`);
    await deleteDoc(docRef);
  }

  /** Get all cargo types for user (real-time stream) */
  getCargoTypes(uid: string): Observable<CargoPreset[]> {
    return new Observable<CargoPreset[]>((subscriber) => {
      const colRef = collection(this.firestore, `users/${uid}/cargo`);
      const unsubscribe = onSnapshot(
        colRef,
        (snapshot) => {
          const cargo: CargoPreset[] = [];
          snapshot.forEach((docSnap) => {
            cargo.push({ id: docSnap.id, ...docSnap.data() } as CargoPreset);
          });
          this.ngZone.run(() => subscriber.next(cargo));
        },
        (error) => {
          console.error('[Firestore] Cargo snapshot error:', error);
          this.ngZone.run(() => subscriber.error(error));
        }
      );
      return unsubscribe;
    });
  }

  /** Add or update cargo type */
  async saveCargoType(uid: string, cargo: CargoPreset): Promise<void> {
    const docRef = doc(this.firestore, `users/${uid}/cargo/${cargo.id}`);
    await setDoc(docRef, cargo);
  }

  /** Delete cargo type */
  async deleteCargoType(uid: string, id: string): Promise<void> {
    const docRef = doc(this.firestore, `users/${uid}/cargo/${id}`);
    await deleteDoc(docRef);
  }

  /** Get recently saved layouts */
  getLayouts(uid: string): Observable<LayoutSnapshot[]> {
    return new Observable<LayoutSnapshot[]>((subscriber) => {
      const colRef = collection(this.firestore, `users/${uid}/layouts`);
      const q = query(colRef, orderBy('timestamp', 'desc'), limit(20));
      const unsubscribe = onSnapshot(
        q,
        (snapshot) => {
          const layouts: LayoutSnapshot[] = [];
          snapshot.forEach((docSnap) => {
            layouts.push({ id: docSnap.id, ...docSnap.data() } as LayoutSnapshot);
          });
          this.ngZone.run(() => subscriber.next(layouts));
        },
        (error) => {
          console.error('[Firestore] Layouts snapshot error:', error);
          this.ngZone.run(() => subscriber.error(error));
        }
      );
      return unsubscribe;
    });
  }

  /** Auto-save layout (we save 1 per browser session) */
  async saveLayout(uid: string, snapshot: LayoutSnapshot): Promise<void> {
    // Save to users/{uid}/layouts/{currentSessionId}
    const docRef = doc(this.firestore, `users/${uid}/layouts/${this.currentSessionId}`);
    await setDoc(docRef, { ...snapshot, id: this.currentSessionId });
  }
}
