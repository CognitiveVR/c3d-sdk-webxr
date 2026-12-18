import { fetch, isBrowser } from './utils/environment';
import Core from './core';

// Define the shape of the QuestionSet response
export interface QuestionSet {
    id: string;
    [key: string]: unknown;
}

export interface BinaryResponse {
    status: number;
    text: string;
}

const NETWORK_TIMEOUT_MS = 30_000;

class Network {
    private core: typeof Core;

    constructor(core: typeof Core) {
        this.core = core;
    }

    /**
     * Check if network is available
     * @returns {boolean} Whether network appears to be available
     */
    isOnline(): boolean {
        // In browser, check navigator.onLine
        if (isBrowser && navigator && typeof navigator.onLine === 'boolean') {
            return navigator.onLine;
        }
        // In Node or other environments, assume online
        return true;
    }

    /**
     * Make a network call to the Cognitive3D API
     * @param suburl - API endpoint path
     * @param content - Request payload
     * @returns Promise resolving to response status or rejection
     */
    networkCall(suburl: string, content: object): Promise<number | string> {
        return new Promise((resolve, reject) => {
            if (!this.core.sceneData.sceneId || !this.core.sceneData.versionNumber) {
                const msg = 'no scene selected';
                reject(msg);
                return;
            }

            const path = `https://${this.core.config.networkHost}/v${this.core.config.networkVersion}/${suburl}/${this.core.sceneData.sceneId}?version=${this.core.sceneData.versionNumber}`;

            // --- LOGGER IMPLEMENTATION ---
            if (this.core.config.LOG) {
                const items = (content as any).data;
                const count = Array.isArray(items) ? `${items.length} items` : 'Object';
                
                console.groupCollapsed(`[C3D] Sending Batch: ${suburl} (${count})`);
                console.log("URL:", path);
                
                let payloadForLog = content;
                if (typeof structuredClone === 'function') {
                    try {
                        payloadForLog = structuredClone(content);
                    } catch (e) {
                        // If structuredClone fails (e.g. complex objects), fallback to original ref
                    }
                }
                console.log("Payload:", payloadForLog);
                console.groupEnd();
            }
            // -----------------------------

            // Runtimes without AbortController (old embedded WebViews) get no timeout.
            const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const options: Record<string, unknown> = {
                method: 'post',
                headers: {
                    'Authorization': `APIKEY:DATA ${this.core.config.APIKey}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify(content)
            };
            if (controller) {
                options.signal = controller.signal;
            }

            if (this.isOnline()) {
                let timedOut = false;
                const timeoutId = controller
                    ? setTimeout(() => {
                        timedOut = true;
                        controller.abort();
                    }, NETWORK_TIMEOUT_MS)
                    : undefined;

                fetch(path, options)
                    .then(res => {
                        clearTimeout(timeoutId);
                        resolve(res.status);
                    })
                    .catch(err => {
                        clearTimeout(timeoutId);
                        console.error('Network error:', err);
                        reject(timedOut
                            ? new Error(`Network.networkCall timed out after ${NETWORK_TIMEOUT_MS} ms: ${path}`)
                            : err);
                    });
            } else {
                const message = 'Network.networkCall failed: please check internet connection.';
                console.log(message);
                resolve(message);
            }
        });
    }

    /**
     * Post a packed Cap'n Proto body to a binary session route of the given scene version.
     * Resolves with the status and, when it is not 200, the response's text; status 0 means
     * the browser reports no connection and nothing was sent.
     */
    networkCallBinary(suburl: string, sceneId: string, versionNumber: string, body: Uint8Array, keepalive = false): Promise<BinaryResponse> {
        return new Promise((resolve, reject) => {
            if (!sceneId || !versionNumber) {
                reject('no scene selected');
                return;
            }
            if (!this.isOnline()) {
                resolve({ status: 0, text: 'no internet connection' });
                return;
            }

            const path = `https://${this.core.config.networkHost}/v${this.core.config.networkVersion}/${suburl}/${sceneId}?version=${versionNumber}`;
            if (this.core.config.LOG) {
                console.log(`[C3D] Sending ${suburl} (${body.length} bytes) to ${path}`);
            }

            const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const options: Record<string, unknown> = {
                method: 'post',
                headers: {
                    'Authorization': `APIKEY:DATA ${this.core.config.APIKey}`,
                    'Content-Type': 'application/octet-stream'
                },
                body
            };
            if (controller) {
                options.signal = controller.signal;
            }
            if (keepalive) {
                options.keepalive = true;
            }
            let timedOut = false;
            const timeoutId = setTimeout(() => {
                timedOut = true;
                if (controller) { controller.abort(); }
                reject(new Error(`Network.networkCallBinary timed out after ${NETWORK_TIMEOUT_MS} ms: ${path}`));
            }, NETWORK_TIMEOUT_MS);

            fetch(path, options)
                .then(res => {
                    if (res.status === 200) {
                        return { status: 200, text: '' };
                    }
                    return res.text().then(
                        text => ({ status: res.status, text }),
                        () => ({ status: res.status, text: '' })
                    );
                })
                .then(response => {
                    clearTimeout(timeoutId);
                    resolve(response);
                })
                .catch(err => {
                    clearTimeout(timeoutId);
                    reject(timedOut
                        ? new Error(`Network.networkCallBinary timed out after ${NETWORK_TIMEOUT_MS} ms: ${path}`)
                        : err);
                });
        });
    }

    /**
     * Get a question set from the Cognitive3D API
     * @param hook - Question set hook
     */
    networkExitpollGet(hook: string): Promise<QuestionSet> {
        return new Promise((resolve, reject) => {
            const path = `https://${this.core.config.networkHost}/v${this.core.config.networkVersion}/questionSetHooks/${hook}/questionSet`;

            console.log(`Network.networkExitpollGet: ${path}`);

            const options = {
                method: 'get',
                headers: {
                    'Authorization': `APIKEY:DATA ${this.core.config.APIKey}`,
                    'Content-Type': 'application/json'
                }
            };

            fetch(path, options)
                .then(response => response.json() as Promise<QuestionSet>)
                .then(payload => resolve(payload))
                .catch(err => reject(err));
        });
    }

    /**
     * Send question set responses to the Cognitive3D API
     * @param questionsetname - Name of the question set
     * @param questionsetversion - Version of the question set
     * @param content - Response payload
     */
    networkExitpollPost(questionsetname: string, questionsetversion: string, content: object): Promise<number> {
        return new Promise((resolve, reject) => {
            const options = {
                method: 'post',
                headers: {
                    'Authorization': `APIKEY:DATA ${this.core.config.APIKey}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify(content)
            };

            const path = `https://${this.core.config.networkHost}/v${this.core.config.networkVersion}/questionSets/${questionsetname}/${questionsetversion}/responses`;

            fetch(path, options)
                .then(res => res.status)
                .then(res => resolve(res))
                .catch(err => {
                    console.error('Error posting exit poll:', err);
                    reject(err);
                });
        });
    }
}

export default Network;